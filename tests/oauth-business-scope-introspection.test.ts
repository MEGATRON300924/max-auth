import { prisma } from "../src/database/prisma";
import { oauthService } from "../src/services/oauth.service";

jest.mock("../src/database/prisma", () => ({
  prisma: {
    oAuthAccessToken: { findUnique: jest.fn() },
    oAuthRefreshToken: { findMany: jest.fn(), updateMany: jest.fn() },
    businessMembership: { findUnique: jest.fn() },
    businessAppConnection: { findUnique: jest.fn() },
  },
}));

const db = prisma as unknown as {
  oAuthAccessToken: { findUnique: jest.Mock };
  oAuthRefreshToken: { findMany: jest.Mock; updateMany: jest.Mock };
  businessMembership: { findUnique: jest.Mock };
  businessAppConnection: { findUnique: jest.Mock };
};

const user = {
  id: "user-1",
  email: "user@example.test",
  username: "maxuser",
  displayName: "MAX User",
  avatarUrl: null,
  subscriptionTier: "FREE",
  verificationStatus: "VERIFIED",
  status: "ACTIVE",
  isAdmin: false,
};

function businessAccessToken(scopes: string[]) {
  return {
    clientId: "client-db-id",
    userId: user.id,
    businessId: "business-db-id",
    scopes,
    refreshFamilyId: null,
    expiresAt: new Date(Date.now() + 60_000),
    revokedAt: null,
    user,
    client: { clientId: "max_client_business", isActive: true },
    businessContext: {
      id: "business-db-id",
      businessId: "maxbiz_0123456789abcdef0123",
      displayName: "Example Business",
      status: "ACTIVE",
      verificationStatus: "VERIFIED",
      emailVerifiedAt: new Date(),
    },
  };
}

describe("OAuth business-scope introspection", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.businessMembership.findUnique.mockResolvedValue({ role: "OWNER", status: "ACTIVE" });
    db.businessAppConnection.findUnique.mockResolvedValue({ status: "ACTIVE" });
  });

  it.each(["MEMBER", "DEVELOPER"])("rejects business:manage after the user's role is downgraded to %s", async (role) => {
    db.oAuthAccessToken.findUnique.mockResolvedValue(businessAccessToken(["business:manage"]));
    db.businessMembership.findUnique.mockResolvedValue({ role, status: "ACTIVE" });

    await expect(oauthService.introspect("business-token")).resolves.toEqual({ active: false });
  });

  it("rejects business:members:manage for a developer role", async () => {
    db.oAuthAccessToken.findUnique.mockResolvedValue(businessAccessToken(["business:members:manage"]));
    db.businessMembership.findUnique.mockResolvedValue({ role: "DEVELOPER", status: "ACTIVE" });

    await expect(oauthService.introspect("business-token")).resolves.toEqual({ active: false });
  });

  it("allows business:apps:manage for an active developer membership", async () => {
    db.oAuthAccessToken.findUnique.mockResolvedValue(businessAccessToken(["business:apps:manage"]));
    db.businessMembership.findUnique.mockResolvedValue({ role: "DEVELOPER", status: "ACTIVE" });

    await expect(oauthService.introspect("business-token")).resolves.toMatchObject({
      active: true,
      business_role: "DEVELOPER",
    });
  });

  it.each(["OWNER", "ADMINISTRATOR"])("allows business management for an active %s", async (role) => {
    db.oAuthAccessToken.findUnique.mockResolvedValue(businessAccessToken(["business:manage", "business:members:manage"]));
    db.businessMembership.findUnique.mockResolvedValue({ role, status: "ACTIVE" });

    await expect(oauthService.introspect("business-token")).resolves.toMatchObject({
      active: true,
      business_role: role,
    });
  });

  it("rejects business access after membership revocation or app disconnection", async () => {
    db.oAuthAccessToken.findUnique.mockResolvedValue(businessAccessToken(["business:read"]));
    db.businessMembership.findUnique.mockResolvedValue({ role: "OWNER", status: "REVOKED" });

    await expect(oauthService.introspect("business-token")).resolves.toEqual({ active: false });

    db.businessMembership.findUnique.mockResolvedValue({ role: "OWNER", status: "ACTIVE" });
    db.businessAppConnection.findUnique.mockResolvedValue({ status: "REVOKED" });

    await expect(oauthService.introspect("business-token")).resolves.toEqual({ active: false });
  });

  it("rejects business app-management access when the business email is no longer verified", async () => {
    db.oAuthAccessToken.findUnique.mockResolvedValue({
      ...businessAccessToken(["business:apps:manage"]),
      businessContext: { ...businessAccessToken(["business:apps:manage"]).businessContext, emailVerifiedAt: null },
    });

    await expect(oauthService.introspect("business-token")).resolves.toEqual({ active: false });
  });
});
