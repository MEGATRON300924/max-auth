const mocks = (() => {
  const tx = {
    subscriptionPayment: { findUnique: jest.fn(), create: jest.fn() },
    subscription: { findFirst: jest.fn(), findUnique: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    billingPayment: { update: jest.fn() },
    user: { update: jest.fn() }
  };
  const prisma = {
    billingPayment: { findUnique: jest.fn() },
    subscriptionPayment: { findUnique: jest.fn() },
    subscription: { findFirst: jest.fn(), findUnique: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    user: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    paystackWebhookEvent: { create: jest.fn(), findUnique: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    tx
  };
  return { prisma, tx };
})();

jest.doMock("../src/database/prisma", () => ({ prisma: mocks.prisma }));
const { paystackService } = require("../src/services/paystack.service") as typeof import("../src/services/paystack.service");

const now = new Date("2026-12-11T10:00:00.000Z");
const pendingPayment = {
  id: "payment-1", userId: "user-1", provider: "PAYSTACK", environment: "LIVE",
  providerReference: "MAX_INITIAL_123456", amountMinor: 500000, currency: "NGN",
  tier: "PRO", billingInterval: "monthly", status: "PENDING",
  createdAt: new Date("2026-12-11T09:00:00.000Z")
};
const activeSubscription = {
  id: "sub-1", userId: "user-1", tier: "PRO", provider: "PAYSTACK", environment: "LIVE",
  providerSubscriptionCode: "SUB_MAX_123", providerCustomerCode: "CUS_MAX_123",
  status: "ACTIVE", cancelAtPeriodEnd: false,
  currentPeriodStart: new Date("2026-12-01T00:00:00.000Z"),
  currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z")
};
const transaction = (reference: string, paidAt = "2027-01-01T00:00:00.000Z") => ({
  reference, status: "success", amount: 500000, currency: "NGN", paid_at: paidAt,
  metadata: { userId: "user-1", planCode: "PRO" },
  customer: { customer_code: "CUS_MAX_123", email: "member@example.com" }
});
const response = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ status: true, data }) });

describe("Paystack subscription lifecycle regression", () => {
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    fetchSpy = jest.spyOn(global, "fetch").mockResolvedValue(response({}) as Response);
    mocks.prisma.$transaction.mockImplementation(async (callback: (client: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.prisma.billingPayment.findUnique.mockResolvedValue(pendingPayment);
    mocks.prisma.user.findUnique.mockResolvedValue({ id: "user-1", email: "member@example.com", status: "ACTIVE" });
    mocks.tx.subscriptionPayment.findUnique.mockResolvedValue(null);
    mocks.tx.subscription.findFirst.mockResolvedValue(null);
    mocks.tx.subscription.create.mockResolvedValue({ id: "sub-created" });
    mocks.tx.subscriptionPayment.create.mockResolvedValue({ id: "sub-payment-1" });
    mocks.tx.billingPayment.update.mockResolvedValue({});
    mocks.tx.user.update.mockResolvedValue({});
    mocks.tx.subscription.update.mockResolvedValue({});
  });

  afterEach(() => fetchSpy.mockRestore());

  it("deduplicates webhook retries using a durable, environment-scoped audit record", async () => {
    const rawBody = Buffer.from('{"event":"charge.success","data":{"reference":"PAYSTACK_REF_123"}}');
    mocks.prisma.paystackWebhookEvent.create.mockResolvedValue({ id: "webhook-1" });
    const first = await paystackService.claimWebhookEvent({ event: "charge.success", data: { reference: "PAYSTACK_REF_123" } }, "LIVE", rawBody);
    expect(first.claimed).toBe(true);

    const uniqueError = Object.assign(new Error("unique"), { code: "P2002" });
    mocks.prisma.paystackWebhookEvent.create.mockRejectedValue(uniqueError);
    mocks.prisma.paystackWebhookEvent.findUnique.mockResolvedValue({
      id: "webhook-1", status: "PROCESSED", updatedAt: new Date()
    });
    const duplicate = await paystackService.claimWebhookEvent({ event: "charge.success", data: { reference: "PAYSTACK_REF_123" } }, "LIVE", rawBody);
    expect(duplicate.claimed).toBe(false);
    expect(duplicate.status).toBe("PROCESSED");
  });

  it("applies a verified plan upgrade to an existing subscription record", async () => {
    const upgradedPayment = { ...pendingPayment, tier: "ULTRA", amountMinor: 1000000 };
    mocks.prisma.billingPayment.findUnique.mockResolvedValue(upgradedPayment);
    mocks.prisma.user.findUnique.mockResolvedValue({ id: "user-1", email: "member@example.com" });
    mocks.tx.subscription.findFirst.mockResolvedValue({ ...activeSubscription, tier: "PRO" });
    fetchSpy.mockResolvedValueOnce(response({
      ...transaction(upgradedPayment.providerReference),
      amount: 1000000,
      metadata: { userId: "user-1", planCode: "ULTRA" },
      subscription_code: "SUB_MAX_123"
    }) as Response);
    await paystackService.verifyAndActivate(upgradedPayment.providerReference);
    expect(mocks.tx.subscription.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ tier: "ULTRA", status: "ACTIVE" })
    }));
  });

  it("activates a verified first payment before subscription.create, then links the later event without reverting ACTIVE", async () => {
    fetchSpy.mockResolvedValueOnce(response(transaction(pendingPayment.providerReference)) as Response);
    await paystackService.verifyAndActivate(pendingPayment.providerReference);
    expect(mocks.tx.subscription.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "ACTIVE", tier: "PRO", userId: "user-1" })
    }));

    mocks.prisma.user.findFirst.mockResolvedValue({ id: "user-1" });
    mocks.prisma.subscription.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...activeSubscription, providerSubscriptionCode: null });
    await paystackService.handleWebhook({
      event: "subscription.create",
      data: {
        subscription_code: "SUB_LATE",
        customer: { email: "member@example.com", customer_code: "CUS_MAX_123" },
        plan: { plan_code: "PLN_ggfkzcsq07epf7g" },
        email_token: "private-token"
      }
    }, "LIVE");
    expect(mocks.prisma.subscription.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "sub-1" },
      data: expect.objectContaining({ providerSubscriptionCode: "SUB_LATE" })
    }));
    expect(mocks.prisma.subscription.create).not.toHaveBeenCalled();
  });

  it("links subscription.create first and activates that same pending row after payment verification", async () => {
    mocks.prisma.user.findFirst.mockResolvedValue({ id: "user-1" });
    mocks.prisma.subscription.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    mocks.prisma.subscription.create.mockResolvedValue({ id: "pending-sub" });
    await paystackService.handleWebhook({
      event: "subscription.create",
      data: {
        subscription_code: "SUB_MAX_123",
        customer: { email: "member@example.com", customer_code: "CUS_MAX_123" },
        plan: { plan_code: "PLN_ggfkzcsq07epf7g" },
        next_payment_date: "2027-01-11T00:00:00.000Z"
      }
    }, "LIVE");
    expect(mocks.prisma.subscription.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "PENDING", providerSubscriptionCode: "SUB_MAX_123" })
    }));

    mocks.tx.subscription.findFirst.mockResolvedValue({ ...activeSubscription, id: "pending-sub", status: "PENDING", currentPeriodStart: null });
    fetchSpy.mockResolvedValueOnce(response(transaction(pendingPayment.providerReference)) as Response);
    await paystackService.verifyAndActivate(pendingPayment.providerReference);
    expect(mocks.tx.subscription.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "pending-sub" },
      data: expect.objectContaining({ status: "ACTIVE", currentPeriodStart: expect.any(Date) })
    }));
  });

  it("verifies recurring renewal references that MAX did not initialize", async () => {
    const renewal = transaction("PAYSTACK_INVOICE_REF_987654");
    fetchSpy
      .mockResolvedValueOnce(response(renewal) as Response)
      .mockResolvedValueOnce(response({
        subscription_code: "SUB_MAX_123", status: "active", amount: 500000,
        next_payment_date: "2027-02-01T00:00:00.000Z",
        plan: { plan_code: "PLN_ggfkzcsq07epf7g" },
        customer: { customer_code: "CUS_MAX_123", email: "member@example.com" }
      }) as Response);
    mocks.prisma.subscription.findFirst.mockResolvedValue(activeSubscription);
    mocks.tx.subscription.findUnique.mockResolvedValue(activeSubscription);

    mocks.prisma.billingPayment.findUnique.mockResolvedValue(null);
    const result = await paystackService.handleWebhook({
      event: "invoice.update",
      data: {
        transaction: { reference: renewal.reference },
        paid: true,
        subscription: { subscription_code: "SUB_MAX_123" },
        period_start: "2027-01-01T00:00:00.000Z"
      }
    }, "LIVE");
    expect(result.activated).toBe(true);
    expect(mocks.tx.subscriptionPayment.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ providerReference: renewal.reference, amountMinor: 500000, currency: "NGN" })
    }));
    expect(mocks.tx.subscription.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "ACTIVE", currentPeriodEnd: new Date("2027-02-01T00:00:00.000Z") })
    }));
  });

  it("does not extend the period twice when a renewal webhook is duplicated", async () => {
    mocks.prisma.subscriptionPayment.findUnique.mockResolvedValue({ id: "already-paid" });
    const result = await paystackService.verifyRecurringCharge(
      "PAYSTACK_INVOICE_REF_987654", "SUB_MAX_123", {}, "LIVE"
    );
    expect(result.alreadyProcessed).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("marks a failed renewal past due without extending the paid-through date", async () => {
    mocks.prisma.subscription.findFirst.mockResolvedValue(activeSubscription);
    fetchSpy.mockResolvedValueOnce(response({ status: "attention" }) as Response);
    await paystackService.handleWebhook({
      event: "invoice.payment_failed",
      data: { subscription: { subscription_code: "SUB_MAX_123" }, period_start: "2027-01-01T00:00:00.000Z" }
    }, "LIVE");
    expect(mocks.prisma.subscription.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "sub-1" },
      data: { status: "PAST_DUE" }
    }));
  });

  it("preserves paid access when Paystack marks a subscription non-renewing", async () => {
    mocks.prisma.subscription.findFirst.mockResolvedValue(activeSubscription);
    fetchSpy.mockResolvedValueOnce(response({ status: "non-renewing" }) as Response);
    await paystackService.handleWebhook({
      event: "subscription.not_renew",
      data: { subscription_code: "SUB_MAX_123" }
    }, "LIVE");
    expect(mocks.prisma.subscription.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { status: "CANCEL_AT_PERIOD_END", cancelAtPeriodEnd: true }
    }));
  });

  it("revokes billing entitlement when Paystack disables the subscription", async () => {
    mocks.prisma.subscription.findFirst.mockResolvedValue({ ...activeSubscription, currentPeriodEnd: new Date("2026-12-01T00:00:00.000Z") });
    fetchSpy.mockResolvedValueOnce(response({ status: "cancelled" }) as Response);
    await paystackService.handleWebhook({
      event: "subscription.disable",
      data: { subscription_code: "SUB_MAX_123" }
    }, "LIVE");
    expect(mocks.prisma.subscription.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "sub-1" }, data: { status: "CANCELLED", cancelAtPeriodEnd: false }
    }));
  });

  it("ignores an out-of-order failed invoice from an earlier paid period", async () => {
    mocks.prisma.subscription.findFirst.mockResolvedValue({
      ...activeSubscription,
      currentPeriodStart: new Date("2027-01-01T00:00:00.000Z")
    });
    await paystackService.handleWebhook({
      event: "invoice.payment_failed",
      data: {
        subscription: { subscription_code: "SUB_MAX_123" },
        period_start: "2026-12-01T00:00:00.000Z"
      }
    }, "LIVE");
    expect(mocks.prisma.subscription.update).not.toHaveBeenCalled();
  });
});
