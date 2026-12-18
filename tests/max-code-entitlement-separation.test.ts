const mocks = (() => ({
  resolveBase: jest.fn(),
  codeSubscriptionFindFirst: jest.fn(),
  periodUpsert: jest.fn()
}))();

jest.doMock("../src/database/prisma", () => ({
  prisma: {
    maxCodeSubscription: { findFirst: mocks.codeSubscriptionFindFirst },
    maxCodeUsagePeriod: { upsert: mocks.periodUpsert }
  }
}));
jest.doMock("../src/services/subscriptionEntitlement.service", () => ({
  resolveSubscriptionEntitlement: mocks.resolveBase
}));

const { maxCodeUsageService } = require("../src/services/maxCodeUsage.service") as typeof import("../src/services/maxCodeUsage.service");

const periodEnd = new Date("2027-01-01T00:00:00.000Z");
const codeSub = (purchaseSource: "STANDALONE" | "ADDON") => ({
  id: "code-sub-1", purchaseSource, currentPeriodStart: new Date("2026-12-01T00:00:00.000Z"),
  currentPeriodEnd: periodEnd, status: "ACTIVE"
});

describe("Max Code product entitlements remain separate from base MAX plans", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mocks.resolveBase.mockResolvedValue({
      tier: "FREE", source: "FREE", isPaidSubscription: false, subscription: null, adminGrant: null
    });
    mocks.codeSubscriptionFindFirst.mockResolvedValue(null);
    mocks.periodUpsert.mockImplementation(async ({ create }: { create: any }) => ({
      ...create, id: "usage-period-1", usedRequests: 0
    }));
  });

  it("grants standalone Max Code without changing the user's base plan", async () => {
    mocks.codeSubscriptionFindFirst.mockResolvedValue(codeSub("STANDALONE"));
    const summary = await maxCodeUsageService.summary("user-1");
    expect(summary.enabled).toBe(true);
    expect(summary.source).toBe("STANDALONE");
    expect(summary.allowance).toBe(500);
    expect(mocks.resolveBase).toHaveBeenCalledWith("user-1", expect.any(Date));
  });

  it("grants the add-on to Free users without replacing their base plan", async () => {
    mocks.codeSubscriptionFindFirst.mockResolvedValue(codeSub("ADDON"));
    const summary = await maxCodeUsageService.summary("user-1");
    expect(summary.enabled).toBe(true);
    expect(summary.source).toBe("ADDON");
    expect(summary.allowance).toBe(100);
    expect(mocks.resolveBase).toHaveBeenCalledWith("user-1", expect.any(Date));
  });

  it("grants the add-on alongside an eligible paid base plan", async () => {
    mocks.resolveBase.mockResolvedValue({
      tier: "PRO", source: "SUBSCRIPTION", isPaidSubscription: true,
      subscription: { tier: "PRO" }, adminGrant: null
    });
    mocks.codeSubscriptionFindFirst.mockResolvedValue(codeSub("ADDON"));
    const summary = await maxCodeUsageService.summary("user-1");
    expect(summary.enabled).toBe(true);
    expect(summary.source).toBe("ADDON");
    expect(summary.allowance).toBe(100);
  });

  it("does not include Max Code automatically with MAX One", async () => {
    mocks.resolveBase.mockResolvedValue({
      tier: "ONE", source: "ADMIN_GRANT", isPaidSubscription: false,
      subscription: null, adminGrant: { tier: "ONE" }
    });
    const summary = await maxCodeUsageService.summary("user-1");
    expect(summary.enabled).toBe(false);
    expect(summary.source).toBeNull();
    expect(summary.allowance).toBe(0);
    expect(mocks.codeSubscriptionFindFirst).toHaveBeenCalledTimes(1);
  });

  it("allows a MAX One user to activate Max Code separately through the add-on", async () => {
    mocks.resolveBase.mockResolvedValue({
      tier: "ONE", source: "ADMIN_GRANT", isPaidSubscription: false,
      subscription: null, adminGrant: { tier: "ONE" }
    });
    mocks.codeSubscriptionFindFirst.mockResolvedValue(codeSub("ADDON"));
    const summary = await maxCodeUsageService.summary("user-1");
    expect(summary.enabled).toBe(true);
    expect(summary.source).toBe("ADDON");
    expect(summary.allowance).toBe(100);
  });
});

export {};
