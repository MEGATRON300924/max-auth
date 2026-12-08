import { prisma } from "../src/database/prisma";
import { oauthService } from "../src/services/oauth.service";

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

const client = { id: "client-db-id", clientId: "max_client_test", isActive: true, isConfidential: false };
const now = new Date("2026-12-08T12:00:00.000Z");
const future = (minutes: number) => new Date(now.getTime() + minutes * 60_000);

function refreshRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: "refresh-row",
    clientId: client.id,
    userId: "user-1",
    businessId: null,
    scopes: ["profile", "offline_access"],
    familyId: "family-1",
    expiresAt: future(60),
    absoluteExpiresAt: future(60 * 24 * 30),
    idleExpiresAt: future(60 * 24 * 7),
    revokedAt: null,
    ...overrides,
  };
}

describe("OAuth refresh-token replay and expiry boundaries", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(now);
    jest.clearAllMocks();
    db.oAuthClient.findUnique.mockResolvedValue(client);
    db.oAuthRefreshToken.findUnique.mockResolvedValue(refreshRecord());
    db.oAuthAccessToken.updateMany.mockResolvedValue({ count: 1 });
    db.oAuthRefreshToken.updateMany.mockResolvedValue({ count: 1 });
    db.$transaction.mockResolvedValue([]);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("returns a retryable conflict for a token rotated within the concurrency grace window", async () => {
    db.oAuthRefreshToken.findUnique.mockResolvedValue(refreshRecord({
      revokedAt: new Date(now.getTime() - 2_000),
    }));

    await expect(oauthService.refreshAccessToken("old-refresh-token", client.clientId))
      .rejects.toMatchObject({ code: "REFRESH_TOKEN_ROTATED" });

    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("revokes the remaining token family after an old refresh-token replay", async () => {
    db.oAuthRefreshToken.findUnique.mockResolvedValue(refreshRecord({
      revokedAt: new Date(now.getTime() - 10_000),
    }));

    await expect(oauthService.refreshAccessToken("replayed-refresh-token", client.clientId))
      .rejects.toMatchObject({ code: "REFRESH_TOKEN_REUSE" });

    expect(db.oAuthAccessToken.updateMany).toHaveBeenCalledWith({
      where: { refreshFamilyId: "family-1", revokedAt: null },
      data: { revokedAt: now },
    });
    expect(db.oAuthRefreshToken.updateMany).toHaveBeenCalledWith({
      where: { familyId: "family-1", revokedAt: null },
      data: { revokedAt: now },
    });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["token expiry", { expiresAt: now }],
    ["idle expiry", { idleExpiresAt: now }],
    ["absolute expiry", { absoluteExpiresAt: now }],
  ])("rejects a refresh token at the %s boundary", async (_label, override) => {
    db.oAuthRefreshToken.findUnique.mockResolvedValue(refreshRecord(override));

    await expect(oauthService.refreshAccessToken("expired-refresh-token", client.clientId))
      .rejects.toMatchObject({ code: "INVALID_GRANT" });

    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("rejects refresh for an inactive account", async () => {
    db.user.findUnique.mockResolvedValue({ status: "SUSPENDED" });

    const tx = {
      oAuthRefreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), create: jest.fn() },
      oAuthAccessToken: { create: jest.fn() },
    };
    db.$transaction.mockImplementation(async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx));

    await expect(oauthService.refreshAccessToken("refresh-token", client.clientId))
      .rejects.toMatchObject({ code: "ACCOUNT_INACTIVE" });

    expect(tx.oAuthAccessToken.create).not.toHaveBeenCalled();
    expect(tx.oAuthRefreshToken.create).not.toHaveBeenCalled();
  });
});
