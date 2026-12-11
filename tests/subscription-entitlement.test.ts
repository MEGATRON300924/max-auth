const mocks = (() => ({
  userFindUnique: jest.fn(),
  subscriptionFindMany: jest.fn(),
  adminGrantFindFirst: jest.fn()
}))();

jest.doMock("../src/database/prisma", () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    subscription: { findMany: mocks.subscriptionFindMany },
    adminPlanGrant: { findFirst: mocks.adminGrantFindFirst }
  }
}));

const { resolveSubscriptionEntitlement, subscriptionHasPaidAccess } = require("../src/services/subscriptionEntitlement.service") as typeof import("../src/services/subscriptionEntitlement.service");

describe("authoritative MAX subscription entitlement resolver", () => {
  const now = new Date("2026-12-11T10:00:00.000Z");
  const user = { id: "user-1", username: "member1", status: "ACTIVE" };

  beforeEach(() => {
    jest.clearAllMocks();
    mocks.userFindUnique.mockResolvedValue(user);
    mocks.subscriptionFindMany.mockResolvedValue([]);
    mocks.adminGrantFindFirst.mockResolvedValue(null);
  });

  it("does not let a pending subscription override a verified active subscription", async () => {
    const active = {
      id: "active-1", tier: "PRO", status: "ACTIVE",
      currentPeriodStart: new Date("2026-12-01T00:00:00.000Z"),
      currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z")
    };
    mocks.subscriptionFindMany.mockResolvedValue([active]);
    const result = await resolveSubscriptionEntitlement("user-1", now);
    expect(result.tier).toBe("PRO");
    expect(result.subscription).toEqual(active);
    expect(mocks.subscriptionFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: { in: ["ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"] },
        currentPeriodEnd: { gt: now }
      })
    }));
  });

  it("keeps a cancellation-at-period-end entitlement until the paid period expires", async () => {
    mocks.subscriptionFindMany.mockResolvedValue([{
      id: "sub-1", tier: "PLUS", status: "CANCEL_AT_PERIOD_END",
      currentPeriodEnd: new Date("2026-12-20T00:00:00.000Z")
    }]);
    expect((await resolveSubscriptionEntitlement("user-1", now)).tier).toBe("PLUS");
  });

  it("keeps a past-due account entitled only through its paid-through date", async () => {
    mocks.subscriptionFindMany.mockResolvedValue([{
      id: "sub-1", tier: "STUDENT", status: "PAST_DUE",
      currentPeriodEnd: new Date("2026-12-20T00:00:00.000Z")
    }]);
    expect((await resolveSubscriptionEntitlement("user-1", now)).tier).toBe("STUDENT");
    mocks.subscriptionFindMany.mockResolvedValue([]);
    expect((await resolveSubscriptionEntitlement("user-1", now)).tier).toBe("FREE");
  });

  it("does not use stale saved plan fields or administrator status as paid entitlement", async () => {
    mocks.userFindUnique.mockResolvedValue({ ...user, isAdmin: true, subscriptionTier: "ULTRA" });
    const result = await resolveSubscriptionEntitlement("user-1", now);
    expect(result.tier).toBe("FREE");
    expect(result.source).toBe("FREE");
  });

  it("resolves an explicit complimentary admin plan grant independently of billing", async () => {
    mocks.adminGrantFindFirst.mockResolvedValue({ id: "grant-1", tier: "ONE", startsAt: now, expiresAt: null });
    const result = await resolveSubscriptionEntitlement("user-1", now);
    expect(result.tier).toBe("ONE");
    expect(result.source).toBe("ADMIN_GRANT");
    expect(result.subscription).toBeNull();
  });

  it("preserves the permanent owner entitlement independently of subscription records", async () => {
    mocks.userFindUnique.mockResolvedValue({ ...user, username: "ZionOpaaje" });
    const result = await resolveSubscriptionEntitlement("user-1", now);
    expect(result.tier).toBe("ONE");
    expect(result.source).toBe("OWNER");
  });

  it("rejects cancelled and expired subscriptions as paid access", () => {
    expect(subscriptionHasPaidAccess({
      status: "CANCELLED", currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z")
    }, now)).toBe(false);
    expect(subscriptionHasPaidAccess({
      status: "ACTIVE", currentPeriodEnd: new Date("2026-12-01T00:00:00.000Z")
    }, now)).toBe(false);
    expect(subscriptionHasPaidAccess({
      status: "ACTIVE", currentPeriodEnd: null
    }, now)).toBe(false);
  });
});

export {};
