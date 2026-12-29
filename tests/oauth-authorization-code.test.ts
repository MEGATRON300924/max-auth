import { createHash } from "node:crypto";
import { prisma } from "../src/database/prisma";
import { oauthService, MAX_OAUTH_SCOPES } from "../src/services/oauth.service";
import { hashToken } from "../src/security/tokens";

jest.mock("../src/database/prisma", () => ({
  prisma: {
    oAuthClient: { findUnique: jest.fn() },
    oAuthAuthorizationCode: { findUnique: jest.fn(), updateMany: jest.fn() },
    oAuthAccessToken: { create: jest.fn(), updateMany: jest.fn() },
    oAuthRefreshToken: { findUnique: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
    businessAppConnection: { upsert: jest.fn() },
    user: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  },
}));

const db = prisma as unknown as {
  oAuthClient: { findUnique: jest.Mock };
  oAuthAuthorizationCode: { findUnique: jest.Mock; updateMany: jest.Mock };
  oAuthAccessToken: { create: jest.Mock; updateMany: jest.Mock };
  oAuthRefreshToken: { findUnique: jest.Mock; create: jest.Mock; updateMany: jest.Mock };
  businessAppConnection: { upsert: jest.Mock };
  user: { findUnique: jest.Mock };
  $transaction: jest.Mock;
};

const client = {
  id: "oauth-client-db-id",
  clientId: "max_client_test_client",
  isActive: true,
  isConfidential: false,
  redirectUris: ["https://client.example/callback"],
};
const activeUser = {
  id: "max-user-1",
  email: "user@example.test",
  username: "maxuser",
  displayName: "MAX User",
  avatarUrl: null,
  subscriptionTier: "FREE",
  verificationStatus: "VERIFIED",
  status: "ACTIVE",
};
const future = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const validVerifier = "a".repeat(43);
const validChallenge = createHash("sha256").update(validVerifier).digest("base64url");

function codeRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: "authorization-code-row",
    clientId: client.id,
    userId: activeUser.id,
    redirectUri: client.redirectUris[0],
    businessId: null,
    scopes: ["profile"],
    codeChallenge: validChallenge,
    codeChallengeMethod: "S256",
    nonce: null,
    usedAt: null,
    expiresAt: future(5),
    ...overrides,
  };
}

function transaction(updateCount = 1) {
  return {
    oAuthAuthorizationCode: {
      updateMany: jest.fn().mockResolvedValue({ count: updateCount }),
    },
    oAuthAccessToken: { create: jest.fn().mockResolvedValue({ id: "access-row" }) },
    oAuthRefreshToken: { create: jest.fn() },
    businessAppConnection: { upsert: jest.fn() },
  };
}

describe("OAuth authorization-code exchange contract", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.oAuthClient.findUnique.mockResolvedValue(client);
    db.oAuthAuthorizationCode.findUnique.mockResolvedValue(codeRecord());
    db.user.findUnique.mockResolvedValue(activeUser);
  });

  it("allows MAX Chat to request connected-apps:write through authorization and consent inspection", async () => {
    const chatClient = {
      ...client,
      clientId: "max_client_OHnbfpb_bEfwe1z9",
      name: "MAX AI",
      scopes: ["openid", "profile", "email", "offline_access"],
    };
    db.oAuthClient.findUnique.mockResolvedValue(chatClient);
    const scope = "openid profile email account:read profile:write memory:read memory:write connected-apps:read connected-apps:write offline_access";
    expect(MAX_OAUTH_SCOPES).toContain("connected-apps:write");

    const authorization = await oauthService.getAuthorizationRequest({
      clientId: chatClient.clientId,
      redirectUri: chatClient.redirectUris[0],
      responseType: "code",
      scope,
      state: "max-chat-scope-test-state",
      codeChallenge: validChallenge,
      codeChallengeMethod: "S256",
    });
    expect(authorization.scopes).toContain("connected-apps:write");

    const inspected = await oauthService.inspectAuthorizationRequest(authorization.requestToken);
    expect(inspected.scopes).toContain("connected-apps:write");
  });

  it("binds code redemption to the exact registered redirect URI", async () => {
    await expect(oauthService.exchangeCode({
      code: "raw-authorization-code",
      clientId: client.clientId,
      redirectUri: "https://client.example.evil/callback",
    })).rejects.toMatchObject({ code: "INVALID_REDIRECT_URI" });
    expect(db.oAuthAuthorizationCode.findUnique).not.toHaveBeenCalled();
  });

  it("rejects an expired authorization code before issuing tokens", async () => {
    db.oAuthAuthorizationCode.findUnique.mockResolvedValue(codeRecord({
      expiresAt: new Date(Date.now() - 1),
    }));

    await expect(oauthService.exchangeCode({
      code: "raw-authorization-code",
      clientId: client.clientId,
      redirectUri: client.redirectUris[0],
      codeVerifier: validVerifier,
    })).rejects.toMatchObject({ code: "INVALID_GRANT" });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("requires a PKCE verifier when the authorization code contains an S256 challenge", async () => {
    db.oAuthAuthorizationCode.findUnique.mockResolvedValue(codeRecord({
      codeChallenge: "a".repeat(43),
      codeChallengeMethod: "S256",
    }));

    await expect(oauthService.exchangeCode({
      code: "raw-authorization-code",
      clientId: client.clientId,
      redirectUri: client.redirectUris[0],
    })).rejects.toMatchObject({ code: "PKCE_REQUIRED" });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("rejects an incorrect PKCE verifier", async () => {
    db.oAuthAuthorizationCode.findUnique.mockResolvedValue(codeRecord({
      codeChallenge: "a".repeat(43),
      codeChallengeMethod: "S256",
    }));

    await expect(oauthService.exchangeCode({
      code: "raw-authorization-code",
      clientId: client.clientId,
      redirectUri: client.redirectUris[0],
      codeVerifier: "incorrect-verifier",
    })).rejects.toMatchObject({ code: "INVALID_GRANT" });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("claims the code exactly once inside the token-issuance transaction", async () => {
    const tx = transaction(1);
    db.$transaction.mockImplementation(async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx));

    const result = await oauthService.exchangeCode({
      code: "raw-authorization-code",
      clientId: client.clientId,
      redirectUri: client.redirectUris[0],
      codeVerifier: validVerifier,
    });

    expect(result.access_token).toBeTruthy();
    expect(tx.oAuthAuthorizationCode.updateMany).toHaveBeenCalledWith({
      where: {
        id: "authorization-code-row",
        usedAt: null,
        expiresAt: { gt: expect.any(Date) },
      },
      data: { usedAt: expect.any(Date) },
    });
    expect(tx.oAuthAccessToken.create).toHaveBeenCalledTimes(1);
    expect(db.oAuthAccessToken.create).not.toHaveBeenCalled();
  });

  it("does not issue a token when another redemption wins the one-time claim", async () => {
    const tx = transaction(0);
    db.$transaction.mockImplementation(async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx));

    await expect(oauthService.exchangeCode({
      code: "raw-authorization-code",
      clientId: client.clientId,
      redirectUri: client.redirectUris[0],
      codeVerifier: validVerifier,
    })).rejects.toMatchObject({ code: "INVALID_GRANT" });
    expect(tx.oAuthAccessToken.create).not.toHaveBeenCalled();
  });

  it("rejects redemption for an inactive MAX account", async () => {
    db.user.findUnique.mockResolvedValue({ ...activeUser, status: "SUSPENDED" });
    await expect(oauthService.exchangeCode({
      code: "raw-authorization-code",
      clientId: client.clientId,
      redirectUri: client.redirectUris[0],
      codeVerifier: validVerifier,
    })).rejects.toMatchObject({ code: "ACCOUNT_INACTIVE" });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("treats a previously consumed code as invalid and revokes its issued client tokens", async () => {
    db.oAuthAuthorizationCode.findUnique.mockResolvedValue(codeRecord({ usedAt: new Date() }));
    db.$transaction.mockResolvedValue([]);

    await expect(oauthService.exchangeCode({
      code: "raw-authorization-code",
      clientId: client.clientId,
      redirectUri: client.redirectUris[0],
    })).rejects.toMatchObject({ code: "INVALID_GRANT" });

    expect(db.oAuthAccessToken.updateMany).toHaveBeenCalledWith({
      where: { clientId: client.id, userId: activeUser.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(db.oAuthRefreshToken.updateMany).toHaveBeenCalledWith({
      where: { clientId: client.id, userId: activeUser.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it("revokes only the matching client's access token when an access token is presented", async () => {
    db.oAuthRefreshToken.findUnique.mockResolvedValue(null);
    db.oAuthAccessToken.updateMany.mockResolvedValue({ count: 1 });

    await oauthService.revokeToken("opaque-access-token", client.clientId);

    expect(db.oAuthAccessToken.updateMany).toHaveBeenCalledWith({
      where: { tokenHash: hashToken("opaque-access-token"), clientId: client.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(db.oAuthRefreshToken.updateMany).not.toHaveBeenCalled();
  });
});
