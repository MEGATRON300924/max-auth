import { prisma } from "../src/database/prisma";
import { oauthService } from "../src/services/oauth.service";

jest.mock("../src/database/prisma", () => ({
  prisma: {
    oAuthAccessToken: { findUnique: jest.fn() },
    oAuthRefreshToken: { findMany: jest.fn(), updateMany: jest.fn() },
  },
}));

const findAccessToken = prisma.oAuthAccessToken.findUnique as jest.Mock;
const now = new Date("2026-12-08T12:00:00.000Z");

function accessRecord(overrides: Record<string, unknown> = {}) {
  return {
    clientId: "client-db-id",
    userId: "user-1",
    businessId: null,
    scopes: ["profile"],
    refreshFamilyId: null,
    expiresAt: new Date(now.getTime() + 60_000),
    revokedAt: null,
    user: {
      id: "user-1",
      email: "user@example.test",
      username: "maxuser",
      displayName: "MAX User",
      avatarUrl: null,
      subscriptionTier: "FREE",
      verificationStatus: "VERIFIED",
      status: "ACTIVE",
      isAdmin: false,
    },
    client: { clientId: "max_client_test", isActive: true },
    businessContext: null,
    ...overrides,
  };
}

describe("OAuth access-token introspection expiry boundaries", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(now);
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    ["already expired", new Date(now.getTime() - 1)],
    ["exactly at expiry", now],
  ])("marks a token %s as inactive", async (_label, expiresAt) => {
    findAccessToken.mockResolvedValue(accessRecord({ expiresAt }));
    await expect(oauthService.introspect("opaque-token")).resolves.toEqual({ active: false });
  });

  it("keeps a non-expired token active for an active user and client", async () => {
    findAccessToken.mockResolvedValue(accessRecord());
    await expect(oauthService.introspect("opaque-token")).resolves.toMatchObject({
      active: true,
      client_id: "max_client_test",
      scopes: ["profile"],
      user: { id: "user-1" },
    });
  });

  it.each([
    ["revoked token", { revokedAt: now }],
    ["inactive user", { user: { ...accessRecord().user, status: "SUSPENDED" } }],
    ["inactive client", { client: { clientId: "max_client_test", isActive: false } }],
  ])("rejects an %s", async (_label, override) => {
    findAccessToken.mockResolvedValue(accessRecord(override));
    await expect(oauthService.introspect("opaque-token")).resolves.toEqual({ active: false });
  });

  it("propagates database failures instead of treating them as invalid credentials", async () => {
    const databaseError = new Error("database unavailable");
    findAccessToken.mockRejectedValue(databaseError);
    await expect(oauthService.introspect("opaque-token")).rejects.toBe(databaseError);
  });
});
