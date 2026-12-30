import { prisma } from "../src/database/prisma";
import { oauthService } from "../src/services/oauth.service";
import { hashToken } from "../src/security/tokens";

jest.mock("../src/database/prisma", () => ({
  prisma: {
    oAuthClient: { findUnique: jest.fn() },
    oAuthRefreshToken: { findUnique: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    oAuthAccessToken: { findUnique: jest.fn(), updateMany: jest.fn() },
    user: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  },
}));

const db = prisma as unknown as {
  oAuthClient: { findUnique: jest.Mock };
  oAuthRefreshToken: { findUnique: jest.Mock; findMany: jest.Mock; updateMany: jest.Mock };
  oAuthAccessToken: { findUnique: jest.Mock; updateMany: jest.Mock };
  user: { findUnique: jest.Mock };
  $transaction: jest.Mock;
};

const client = { id: "oauth-client-db-id", clientId: "max_client_vA5p1zFbyNHuilFx", isActive: true, isConfidential: false };
const future = (minutes: number) => new Date(Date.now() + minutes * 60_000);

function refreshRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: "refresh-token-row",
    clientId: client.id,
    userId: "max-user-id",
    businessId: null,
    scopes: ["openid", "profile", "email", "offline_access"],
    familyId: "refresh-family-id",
    expiresAt: future(60 * 24 * 30),
    absoluteExpiresAt: future(60 * 24 * 30),
    idleExpiresAt: future(60 * 24 * 30),
    revokedAt: null,
    ...overrides,
  };
}

describe("OAuth refresh rotation and introspection", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.oAuthClient.findUnique.mockResolvedValue(client);
    db.user.findUnique.mockResolvedValue({ status: "ACTIVE" });
  });

  it("coalesces simultaneous refresh requests for the same token within one MAX Auth instance", async () => {
    const original = refreshRecord();
    db.oAuthRefreshToken.findUnique.mockResolvedValue(original);
    const tx = {
      oAuthRefreshToken: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => data),
      },
      oAuthAccessToken: {
        create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => data),
      },
    };
    db.$transaction.mockImplementation(async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx));

    const [first, second] = await Promise.all([
      oauthService.refreshAccessToken("same-refresh-token", client.clientId),
      oauthService.refreshAccessToken("same-refresh-token", client.clientId),
    ]);

    expect(first).toEqual(second);
    expect(first.access_token).toBeTruthy();
    expect(first.refresh_token).toBeTruthy();
    expect(tx.oAuthRefreshToken.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.oAuthAccessToken.create).toHaveBeenCalledTimes(1);
  });

  it("does not revoke a valid token family when a concurrent rotation wins after the request timestamp", async () => {
    const original = refreshRecord();
    let winningRevocation: Date | null = null;

    db.oAuthRefreshToken.findUnique.mockImplementation(async (args: { where: { tokenHash?: string } }) => {
      if (args.where.tokenHash) return original;
      return { revokedAt: winningRevocation };
    });

    const tx = {
      oAuthRefreshToken: {
        updateMany: jest.fn(async () => {
          // Model the other request committing after this request captured its timestamp.
          await new Promise((resolve) => setTimeout(resolve, 15));
          winningRevocation = new Date();
          return { count: 0 };
        }),
      },
      oAuthAccessToken: { create: jest.fn() },
    };
    db.$transaction.mockImplementation(async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx));

    await expect(oauthService.refreshAccessToken("old-refresh-token", client.clientId))
      .rejects.toMatchObject({ code: "REFRESH_TOKEN_ROTATED" });

    expect(db.oAuthAccessToken.updateMany).not.toHaveBeenCalled();
    expect(db.oAuthRefreshToken.updateMany).not.toHaveBeenCalled();
  });

  it("introspects the access token created by a successful refresh and returns a rotated refresh token", async () => {
    const original = refreshRecord();
    let issuedAccessToken: Record<string, unknown> | undefined;
    let issuedRefreshToken: Record<string, unknown> | undefined;

    db.oAuthRefreshToken.findUnique.mockResolvedValue(original);

    const tx = {
      oAuthRefreshToken: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          issuedRefreshToken = data;
          return data;
        }),
      },
      oAuthAccessToken: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          issuedAccessToken = data;
          return data;
        }),
      },
    };
    db.$transaction.mockImplementation(async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx));

    const refreshed = await oauthService.refreshAccessToken("old-refresh-token", client.clientId);

    expect(refreshed.refresh_token).toBeTruthy();
    expect(refreshed.access_token).toBeTruthy();
    expect(refreshed.scope).toContain("offline_access");
    expect(issuedRefreshToken).toBeTruthy();
    expect(issuedAccessToken).toBeTruthy();

    db.oAuthAccessToken.findUnique.mockResolvedValue({
      tokenHash: hashToken(refreshed.access_token),
      clientId: client.id,
      userId: "max-user-id",
      businessId: null,
      scopes: original.scopes,
      refreshFamilyId: original.familyId,
      expiresAt: future(10),
      revokedAt: null,
      user: {
        id: "max-user-id",
        email: "school-admin@example.test",
        username: "schooladmin",
        displayName: "School Admin",
        avatarUrl: null,
        subscriptionTier: "FREE",
        verificationStatus: "VERIFIED",
        status: "ACTIVE",
        isAdmin: false,
      },
      client: { clientId: client.clientId, isActive: true },
      businessContext: null,
    });
    db.oAuthRefreshToken.findMany.mockResolvedValue([
      { id: "rotated-refresh-row", absoluteExpiresAt: original.absoluteExpiresAt },
    ]);

    const introspection = await oauthService.introspect(refreshed.access_token);

    expect(introspection.active).toBe(true);
    if (introspection.active) {
      expect(introspection.client_id).toBe(client.clientId);
      expect(introspection.scopes).toContain("offline_access");
      expect(introspection.user.id).toBe("max-user-id");
    }
    expect(db.oAuthRefreshToken.updateMany).toHaveBeenCalled();
  });
  it("revokes every access token in a family when its refresh token is revoked", async () => {
    db.oAuthRefreshToken.findUnique.mockResolvedValue({
      clientId: client.id,
      familyId: "refresh-family-id",
    });
    db.$transaction.mockResolvedValue([]);

    await oauthService.revokeToken("refresh-token-to-revoke", client.clientId);

    expect(db.oAuthAccessToken.updateMany).toHaveBeenCalledWith({
      where: { refreshFamilyId: "refresh-family-id", revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(db.oAuthRefreshToken.updateMany).toHaveBeenCalledWith({
      where: { familyId: "refresh-family-id", revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it("does not introspect an access token after its refresh family has expired or been revoked", async () => {
    db.oAuthAccessToken.findUnique.mockResolvedValue({
      tokenHash: hashToken("orphaned-access-token"),
      clientId: client.id,
      userId: "max-user-id",
      businessId: null,
      scopes: ["openid", "profile", "email", "offline_access"],
      refreshFamilyId: "inactive-family",
      expiresAt: future(10),
      revokedAt: null,
      user: {
        id: "max-user-id",
        email: "school-admin@example.test",
        username: "schooladmin",
        displayName: "School Admin",
        avatarUrl: null,
        subscriptionTier: "FREE",
        verificationStatus: "VERIFIED",
        status: "ACTIVE",
        isAdmin: false,
      },
      client: { clientId: client.clientId, isActive: true },
      businessContext: null,
    });
    db.oAuthRefreshToken.findMany.mockResolvedValue([]);

    await expect(oauthService.introspect("orphaned-access-token")).resolves.toEqual({ active: false });
    expect(db.oAuthRefreshToken.updateMany).not.toHaveBeenCalled();
  });

});
