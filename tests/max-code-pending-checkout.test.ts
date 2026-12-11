const mocks = (() => ({
  userFindUnique: jest.fn(),
  systemSettingFindUnique: jest.fn(),
  subscriptionFindFirst: jest.fn(),
  subscriptionCreate: jest.fn(),
  subscriptionUpdate: jest.fn(),
  usageSummary: jest.fn(),
  resolveBase: jest.fn()
}))();

jest.doMock("../src/database/prisma", () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    systemSetting: { findUnique: mocks.systemSettingFindUnique },
    maxCodeSubscription: {
      findFirst: mocks.subscriptionFindFirst,
      create: mocks.subscriptionCreate,
      update: mocks.subscriptionUpdate
    }
  }
}));
jest.doMock("../src/config/env", () => ({ env: {} }));
jest.doMock("../src/services/maxCodeUsage.service", () => ({
  maxCodeUsageService: { summary: mocks.usageSummary }
}));
jest.doMock("../src/services/subscriptionEntitlement.service", () => ({
  resolveSubscriptionEntitlement: mocks.resolveBase
}));

const { maxCodeBillingService } = require("../src/services/maxCodeBilling.service") as typeof import("../src/services/maxCodeBilling.service");

const pendingCheckout = (purchaseSource: "STANDALONE" | "ADDON" = "STANDALONE") => ({
  id: "pending-max-code-1",
  userId: "user-1",
  purchaseSource,
  status: "PENDING",
  provider: "PAYSTACK",
  environment: "LIVE",
  amountMinor: purchaseSource === "STANDALONE" ? 500000 : 55000,
  currency: "NGN",
  checkoutUrl: "https://checkout.paystack.com/existing-session",
  providerReference: "MAXCODE-existing",
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  createdAt: new Date()
});

describe("Max Code pending checkout lifecycle", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mocks.userFindUnique.mockResolvedValue({
      id: "user-1",
      email: "user@example.com",
      username: "user",
      fullName: "MAX User",
      country: "NG",
      pricingCountry: null,
      status: "ACTIVE"
    });
    mocks.systemSettingFindUnique.mockResolvedValue({ value: false });
    mocks.resolveBase.mockResolvedValue({
      tier: "FREE",
      source: "FREE",
      isPaidSubscription: false,
      subscription: null,
      adminGrant: null
    });
    mocks.usageSummary.mockResolvedValue({
      enabled: false,
      source: null,
      allowance: 0,
      used: 0,
      remaining: 0,
      periodStart: new Date("2026-12-01T00:00:00.000Z"),
      periodEnd: new Date("2027-01-01T00:00:00.000Z")
    });
    mocks.subscriptionCreate.mockResolvedValue({});
  });

  it("returns a recent pending checkout in the catalogue and disables duplicate product options", async () => {
    mocks.subscriptionFindFirst.mockResolvedValue(pendingCheckout());

    const catalogue = await maxCodeBillingService.catalog("user-1");

    expect(catalogue.activeSubscription).toMatchObject({
      status: "PENDING",
      checkoutUrl: "https://checkout.paystack.com/existing-session",
      provider: "PAYSTACK"
    });
    expect(catalogue.products.find((product: { code: string }) => product.code === "STANDALONE")?.available).toBe(false);
  });

  it("reuses the existing checkout URL instead of creating another pending subscription", async () => {
    mocks.subscriptionFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(pendingCheckout());

    const result = await maxCodeBillingService.checkout("user-1", "STANDALONE");

    expect(result).toMatchObject({
      authorizationUrl: "https://checkout.paystack.com/existing-session",
      provider: "PAYSTACK",
      resumed: true
    });
    expect(mocks.subscriptionCreate).not.toHaveBeenCalled();
  });

  it("blocks a second product checkout while another Max Code checkout is pending", async () => {
    mocks.subscriptionFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(pendingCheckout("ADDON"));

    await expect(maxCodeBillingService.checkout("user-1", "STANDALONE"))
      .rejects.toMatchObject({ code: "MAX_CODE_CHECKOUT_PENDING" });
    expect(mocks.subscriptionCreate).not.toHaveBeenCalled();
  });
});

export {};
