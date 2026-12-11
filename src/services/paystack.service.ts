import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { prisma } from "../database/prisma";
import { env } from "../config/env";
import { MAX_PLAN_CATALOG, MaxPaidPlanCode } from "../config/planCatalog";
import { AppError } from "../utils/AppError";

type PaystackEnvelope<T> = { status: boolean; message?: string; data: T };
type PaystackTransaction = {
  reference: string;
  status: string;
  amount: number;
  currency: string;
  paid_at?: string | null;
  metadata?: Record<string, unknown> | null;
  customer?: { customer_code?: string; email?: string } | null;
  subscription?: { subscription_code?: string; next_payment_date?: string | null } | null;
  subscription_code?: string;
  plan?: { plan_code?: string; amount?: number } | null;
};
type PaystackSubscription = {
  subscription_code?: string;
  status?: string;
  amount?: number;
  next_payment_date?: string | null;
  customer?: { customer_code?: string; email?: string } | null;
  plan?: { plan_code?: string; amount?: number } | null;
};
type PaystackWebhookEvent = { event?: string; data?: Record<string, any> };

type BillingEnvironment = "LIVE" | "TEST";

function planCodes(environment: BillingEnvironment): Record<MaxPaidPlanCode, string> {
  return environment === "TEST" ? {
    STUDENT: (env.PAYSTACK_TEST_PLAN_STUDENT || env.PAYSTACK_PLAN_STUDENT),
    PLUS: (env.PAYSTACK_TEST_PLAN_PLUS || env.PAYSTACK_PLAN_PLUS),
    PRO: (env.PAYSTACK_TEST_PLAN_PRO || env.PAYSTACK_PLAN_PRO),
    ULTRA: (env.PAYSTACK_TEST_PLAN_ULTRA || env.PAYSTACK_PLAN_ULTRA),
    ONE: (env.PAYSTACK_TEST_PLAN_ONE || env.PAYSTACK_PLAN_ONE),
  } : {
    STUDENT: env.PAYSTACK_PLAN_STUDENT,
    PLUS: env.PAYSTACK_PLAN_PLUS,
    PRO: env.PAYSTACK_PLAN_PRO,
    ULTRA: env.PAYSTACK_PLAN_ULTRA,
    ONE: env.PAYSTACK_PLAN_ONE,
  };
}

function secretKey(environment: BillingEnvironment = "LIVE") {
  const key = environment === "TEST" ? env.PAYSTACK_TEST_SECRET_KEY : env.PAYSTACK_SECRET_KEY;
  if (!key) throw AppError.conflict(`Paystack ${environment.toLowerCase()} credentials are not configured on MAX Auth yet.`, "PAYSTACK_NOT_CONFIGURED");
  return key;
}

async function currentBillingEnvironment(): Promise<BillingEnvironment> {
  const setting = await prisma.systemSetting.findUnique({ where: { key: "paystack_test_mode_enabled" } });
  return setting?.value === true ? "TEST" : "LIVE";
}

function safeHexEqual(expected: Buffer, suppliedHex: string) {
  if (!/^[0-9a-f]{128}$/i.test(suppliedHex)) return false;
  const supplied = Buffer.from(suppliedHex, "hex");
  return supplied.length === expected.length && timingSafeEqual(expected, supplied);
}

function verifySignatureForEnvironment(rawBody: Buffer, headers: { paystackSignature?: string; legacySignature?: string }, environment: BillingEnvironment, now: number) {
  const webhookSecret = environment === "TEST" ? env.PAYSTACK_TEST_WEBHOOK_SECRET : env.PAYSTACK_WEBHOOK_SECRET;
  const apiSecret = environment === "TEST" ? env.PAYSTACK_TEST_SECRET_KEY : env.PAYSTACK_SECRET_KEY;

  // New signing-secret format: Paystack-Signature: t=<unix>,v1=<key-id>:<hex>
  if (headers.paystackSignature && webhookSecret) {
    let timestamp: number | null = null;
    const signatures: string[] = [];
    for (const part of headers.paystackSignature.split(",")) {
      const separator = part.indexOf("=");
      if (separator < 0) continue;
      const key = part.slice(0, separator).trim();
      const value = part.slice(separator + 1).trim();
      if (key === "t") {
        if (timestamp !== null || !/^\d+$/.test(value)) return false;
        timestamp = Number(value);
      } else if (key === "v1") {
        const colon = value.indexOf(":");
        if (colon > 0) signatures.push(value.slice(colon + 1));
      }
    }
    if (timestamp === null || Math.abs(now - timestamp) > 300 || signatures.length === 0) return false;
    const expected = createHmac("sha512", webhookSecret)
      .update(String(timestamp) + ".")
      .update(rawBody)
      .digest();
    return signatures.some((signature) => safeHexEqual(expected, signature));
  }

  // Legacy format remains supported while the Paystack API secret key is active.
  if (headers.legacySignature && apiSecret) {
    const expected = createHmac("sha512", apiSecret).update(rawBody).digest();
    return safeHexEqual(expected, headers.legacySignature);
  }
  return false;
}

export function identifyPaystackWebhookEnvironment(rawBody: Buffer | undefined, headers: {
  paystackSignature?: string;
  legacySignature?: string;
}, now = Math.floor(Date.now() / 1000)): BillingEnvironment | null {
  if (!Buffer.isBuffer(rawBody)) return null;
  if (verifySignatureForEnvironment(rawBody, headers, "TEST", now)) return "TEST";
  if (verifySignatureForEnvironment(rawBody, headers, "LIVE", now)) return "LIVE";
  return null;
}

export function verifyPaystackWebhookSignature(rawBody: Buffer | undefined, headers: {
  paystackSignature?: string;
  legacySignature?: string;
}, now = Math.floor(Date.now() / 1000)) {
  return identifyPaystackWebhookEnvironment(rawBody, headers, now) !== null;
}

async function paystackRequest<T>(path: string, init?: RequestInit, environment: BillingEnvironment = "LIVE"): Promise<T> {
  const response = await fetch(`https://api.paystack.co${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${secretKey(environment)}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(12_000),
  });
  const payload = await response.json() as PaystackEnvelope<T>;
  if (!response.ok || !payload.status) {
    throw AppError.conflict(payload.message || "Paystack could not complete the request.", "PAYSTACK_REQUEST_FAILED");
  }
  return payload.data;
}


function safeWebhookPayload(value: unknown, key = ""): any {
  if (/email_token|authorization|email|phone|account_number|account_name|card|bin|last4/i.test(key)) return "[REDACTED]";
  if (Array.isArray(value)) return value.map((item) => safeWebhookPayload(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([childKey, childValue]) => [childKey, safeWebhookPayload(childValue, childKey)]));
  }
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) return value;
  return String(value);
}

function validDate(value: unknown): Date | null {
  if (typeof value !== "string" && typeof value !== "number" && !(value instanceof Date)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function nextMonthlyPeriod(paidAt: Date, currentEnd?: Date | null) {
  const base = currentEnd && currentEnd > paidAt ? new Date(currentEnd) : new Date(paidAt);
  if (base <= paidAt) base.setUTCMonth(base.getUTCMonth() + 1);
  return base;
}

export const paystackService = {
  async claimWebhookEvent(event: PaystackWebhookEvent, environment: BillingEnvironment, rawBody: Buffer) {
    const data = event.data ?? {};
    const idempotencyKey = createHash("sha256").update(environment + ".").update(rawBody).digest("hex");
    const subscriptionCode = data.subscription?.subscription_code || data.subscription_code;
    const transactionReference = data.reference || data.transaction?.reference;
    try {
      const record = await prisma.paystackWebhookEvent.create({
        data: {
          environment, idempotencyKey,
          eventType: String(event.event || "unknown").slice(0, 64),
          subscriptionCode: typeof subscriptionCode === "string" ? subscriptionCode : null,
          transactionReference: typeof transactionReference === "string" ? transactionReference : null,
          payload: safeWebhookPayload(event), status: "PROCESSING"
        },
        select: { id: true }
      });
      return { id: record.id, claimed: true };
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && (error as {code?: string}).code === "P2002")) throw error;
      const existing = await prisma.paystackWebhookEvent.findUnique({ where: { idempotencyKey } });
      if (!existing) throw error;
      const staleBefore = new Date(Date.now() - 5 * 60 * 1000);
      if (existing.status === "PROCESSED" || (existing.status === "PROCESSING" && existing.updatedAt >= staleBefore)) {
        return { id: existing.id, claimed: false, status: existing.status };
      }
      const reclaimed = await prisma.paystackWebhookEvent.updateMany({
        where: { id: existing.id, status: existing.status, updatedAt: existing.updatedAt },
        data: { status: "PROCESSING", attempts: { increment: 1 }, lastError: null }
      });
      return { id: existing.id, claimed: reclaimed.count === 1, status: reclaimed.count === 1 ? "PROCESSING" : existing.status };
    }
  },

  async completeWebhookEvent(id: string) {
    await prisma.paystackWebhookEvent.update({ where: { id }, data: { status: "PROCESSED", processedAt: new Date(), lastError: null } });
  },

  async failWebhookEvent(id: string, error: unknown) {
    await prisma.paystackWebhookEvent.update({ where: { id }, data: { status: "FAILED", lastError: String(error).slice(0, 2000) } }).catch(() => undefined);
  },

  async initializeCheckout(userId: string, planCode: string) {
    if (!Object.prototype.hasOwnProperty.call(planCodes(await currentBillingEnvironment()), planCode)) throw AppError.badRequest("Choose a valid MAX paid plan.", "INVALID_PLAN");
    const tier = planCode as MaxPaidPlanCode;
    const plan = MAX_PLAN_CATALOG[tier];
    const environment = await currentBillingEnvironment();
    const paystackPlanCode = planCodes(environment)[tier];
    if (!paystackPlanCode) throw AppError.conflict("The selected Paystack plan is not configured.", "PAYSTACK_PLAN_NOT_CONFIGURED");

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, username: true, status: true, subscriptionTier: true },
    });
    if (!user || user.status !== "ACTIVE") throw AppError.unauthorized("An active MAX Auth account is required.");

    const pendingCheckout = await prisma.billingPayment.findFirst({
      where: {
        userId, provider: "PAYSTACK", environment, tier,
        status: "PENDING",
        createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) }
      },
      orderBy: { createdAt: "desc" }
    });
    if (pendingCheckout?.checkoutUrl) {
      return { authorizationUrl: pendingCheckout.checkoutUrl, reference: pendingCheckout.providerReference, reused: true };
    }
    if (pendingCheckout) {
      throw AppError.conflict("A MAX plan checkout is already being prepared. Retry shortly.", "CHECKOUT_ALREADY_PENDING");
    }

    const reference = `MAX${Date.now()}${randomBytes(10).toString("hex")}`;
    const amountMinor = plan.monthly.NGN * 100;
    await prisma.billingPayment.create({
      data: {
        userId,
        provider: "PAYSTACK",
        environment,
        providerReference: reference,
        amountMinor,
        currency: "NGN",
        tier,
        billingInterval: "monthly",
        status: "PENDING",
      },
    });

    try {
      const data = await paystackRequest<{
        authorization_url: string;
        access_code: string;
        reference: string;
      }>("/transaction/initialize", {
        method: "POST",
        body: JSON.stringify({
          email: user.email,
          amount: amountMinor,
          currency: "NGN",
          reference,
          plan: paystackPlanCode,
          callback_url: env.PAYSTACK_CALLBACK_URL,
          metadata: {
            product: "MAX_AI",
            userId,
            username: user.username,
            planCode: tier,
            billingInterval: "monthly",
          },
        }),
      }, environment);
      if (!data.authorization_url || data.reference !== reference) {
        throw AppError.conflict("Paystack returned an invalid checkout response.", "PAYSTACK_INVALID_RESPONSE");
      }
      await prisma.billingPayment.update({
        where: { providerReference: reference },
        data: { checkoutUrl: data.authorization_url },
      });
      return { authorizationUrl: data.authorization_url, reference };
    } catch (error) {
      await prisma.billingPayment.update({
        where: { providerReference: reference },
        data: { status: "FAILED" },
      }).catch(() => undefined);
      throw error;
    }
  },

  async verifyAndActivate(reference: string, webhookData?: Record<string, any>) {
    if (!/^[A-Za-z0-9.=\\-]{8,100}$/.test(reference)) throw AppError.badRequest("Invalid payment reference.");
    const payment = await prisma.billingPayment.findUnique({ where: { providerReference: reference } });
    if (!payment) throw AppError.notFound("MAX payment reference not found.", "PAYMENT_NOT_FOUND");
    if (payment.status === "SUCCESS") return { activated: true, alreadyProcessed: true };

    const environment = payment.environment === "TEST" ? "TEST" : "LIVE";
    const verified = await paystackRequest<PaystackTransaction>(
      `/transaction/verify/${encodeURIComponent(reference)}`, { method: "GET" }, environment
    );
    const metadata = verified.metadata ?? {};
    if (verified.reference !== reference || verified.status !== "success" ||
        verified.currency !== payment.currency || verified.amount !== payment.amountMinor) {
      throw AppError.conflict("The payment could not be verified against the expected MAX plan and amount.", "PAYMENT_VERIFICATION_FAILED");
    }
    if (metadata.userId !== payment.userId) {
      throw AppError.conflict("The verified payment does not match this MAX account.", "PAYMENT_ACCOUNT_MISMATCH");
    }
    if (metadata.planCode !== payment.tier) {
      throw AppError.conflict("The verified payment does not match the selected MAX plan.", "PAYMENT_PLAN_MISMATCH");
    }
    const user = await prisma.user.findUnique({ where: { id: payment.userId }, select: { id: true, email: true } });
    if (!user || (verified.customer?.email && verified.customer.email.toLowerCase() !== user.email.toLowerCase())) {
      throw AppError.conflict("The verified payment customer does not match the MAX account.", "PAYMENT_ACCOUNT_MISMATCH");
    }
    const expectedPlan = planCodes(environment)[payment.tier as MaxPaidPlanCode];
    if (!expectedPlan) throw AppError.conflict("The payment references an unsupported MAX plan.", "PAYMENT_PLAN_MISMATCH");
    if (verified.plan?.plan_code && verified.plan.plan_code !== expectedPlan) {
      throw AppError.conflict("The verified payment used a different Paystack plan.", "PAYMENT_PLAN_MISMATCH");
    }

    const paidAt = validDate(verified.paid_at) ?? new Date();
    const subscriptionCode = webhookData?.subscription?.subscription_code ||
      webhookData?.subscription_code || verified.subscription?.subscription_code ||
      verified.subscription_code || null;
    const customerCode = verified.customer?.customer_code || webhookData?.customer?.customer_code || null;
    const candidateEnd = validDate(verified.subscription?.next_payment_date) ||
      validDate(webhookData?.subscription?.next_payment_date);
    const periodEnd = candidateEnd && candidateEnd > paidAt ? candidateEnd : nextMonthlyPeriod(paidAt);

    try {
      await prisma.$transaction(async (tx) => {
        const duplicate = await tx.subscriptionPayment.findUnique({ where: { providerReference: reference } });
        if (duplicate) {
          await tx.billingPayment.update({ where: { providerReference: reference }, data: { status: "SUCCESS", paidAt } });
          return;
        }
        let existing = subscriptionCode
          ? await tx.subscription.findFirst({ where: { providerSubscriptionCode: subscriptionCode, environment } })
          : null;
        if (existing && existing.userId !== payment.userId) {
          throw AppError.conflict("The Paystack subscription is already linked to another MAX account.", "SUBSCRIPTION_ACCOUNT_MISMATCH");
        }
        if (!existing) {
          existing = await tx.subscription.findFirst({
            where: {
              userId: payment.userId, provider: "PAYSTACK", environment, tier: payment.tier,
              ...(customerCode ? { providerCustomerCode: customerCode } : {}),
              status: "PENDING",
              createdAt: { gte: new Date(payment.createdAt.getTime() - 5 * 60 * 1000) }
            },
            orderBy: { createdAt: "desc" }
          });
        }

        let subscriptionId: string;
        let applyEntitlement = true;
        if (existing) {
          subscriptionId = existing.id;
          applyEntitlement = !existing.currentPeriodStart || paidAt >= existing.currentPeriodStart;
          if (existing.status === "CANCELLED" && existing.currentPeriodEnd && paidAt <= existing.currentPeriodEnd) {
            applyEntitlement = false;
          }
          await tx.subscription.update({
            where: { id: existing.id },
            data: {
              ...(applyEntitlement ? {
                tier: payment.tier,
                billingInterval: payment.billingInterval,
                status: existing.cancelAtPeriodEnd ? "CANCEL_AT_PERIOD_END" : "ACTIVE",
                currentPeriodStart: paidAt,
                currentPeriodEnd: periodEnd
              } : {}),
              provider: "PAYSTACK",
              providerCustomerCode: customerCode || existing.providerCustomerCode,
              ...(subscriptionCode ? { providerSubscriptionCode: subscriptionCode } : {})
            }
          });
        } else {
          const created = await tx.subscription.create({
            data: {
              userId: payment.userId, tier: payment.tier, billingInterval: payment.billingInterval,
              status: "ACTIVE", provider: "PAYSTACK", environment, providerCustomerCode: customerCode,
              ...(subscriptionCode ? { providerSubscriptionCode: subscriptionCode } : {}),
              currentPeriodStart: paidAt, currentPeriodEnd: periodEnd, cancelAtPeriodEnd: false
            }
          });
          subscriptionId = created.id;
        }

        await tx.subscriptionPayment.create({
          data: {
            subscriptionId, provider: "PAYSTACK", environment, providerReference: reference,
            amountMinor: verified.amount, currency: verified.currency, status: "SUCCESS",
            paidAt, periodStart: paidAt, periodEnd
          }
        });
        await tx.billingPayment.update({ where: { providerReference: reference }, data: { status: "SUCCESS", paidAt } });
        if (environment === "LIVE" && applyEntitlement) {
          await tx.user.update({ where: { id: payment.userId }, data: { subscriptionTier: payment.tier } });
        }
      });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && (error as {code?: string}).code === "P2002") {
        const duplicate = await prisma.subscriptionPayment.findUnique({ where: { providerReference: reference } });
        if (duplicate) return { activated: true, alreadyProcessed: true };
      }
      throw error;
    }
    return { activated: true, alreadyProcessed: false };
  },

  async verifyRecurringCharge(reference: string, subscriptionCode: string, webhookData: Record<string, any>, environment: BillingEnvironment) {
    if (!/^[A-Za-z0-9.=\\-]{8,100}$/.test(reference) || !subscriptionCode) return { activated: false };
    const duplicate = await prisma.subscriptionPayment.findUnique({ where: { providerReference: reference } });
    if (duplicate) return { activated: true, alreadyProcessed: true };
    const subscription = await prisma.subscription.findFirst({
      where: { provider: "PAYSTACK", environment, providerSubscriptionCode: subscriptionCode }
    });
    if (!subscription) throw AppError.notFound("Paystack recurring subscription is not linked to a MAX account yet.", "SUBSCRIPTION_NOT_FOUND");
    const user = await prisma.user.findUnique({ where: { id: subscription.userId }, select: { id: true, email: true, status: true } });
    if (!user || user.status !== "ACTIVE") throw AppError.notFound("Active MAX Auth account not found.", "ACTIVE_USER_NOT_FOUND");

    const [verified, remote] = await Promise.all([
      paystackRequest<PaystackTransaction>(`/transaction/verify/${encodeURIComponent(reference)}`, { method: "GET" }, environment),
      paystackRequest<PaystackSubscription>(`/subscription/${encodeURIComponent(subscriptionCode)}`, { method: "GET" }, environment)
    ]);
    const remoteTier = Object.entries(planCodes(environment)).find(([, value]) => value === remote.plan?.plan_code)?.[0] as MaxPaidPlanCode | undefined;
    if (!remoteTier) throw AppError.conflict("The Paystack subscription is using an unrecognised MAX plan.", "PAYMENT_PLAN_MISMATCH");
    const expectedAmount = MAX_PLAN_CATALOG[remoteTier].monthly.NGN * 100;
    const expectedPlan = planCodes(environment)[remoteTier];
    if (verified.reference !== reference || verified.status !== "success" ||
        verified.currency !== "NGN" || verified.amount !== expectedAmount ||
        remote.subscription_code !== subscriptionCode || remote.amount !== expectedAmount ||
        remote.plan?.plan_code !== expectedPlan) {
      throw AppError.conflict("The recurring Paystack payment or subscription does not match the MAX plan.", "RENEWAL_VERIFICATION_FAILED");
    }
    if (verified.customer?.email && verified.customer.email.toLowerCase() !== user.email.toLowerCase()) {
      throw AppError.conflict("The recurring payment customer does not match the MAX account.", "PAYMENT_ACCOUNT_MISMATCH");
    }
    if (subscription.providerCustomerCode && remote.customer?.customer_code &&
        subscription.providerCustomerCode !== remote.customer.customer_code) {
      throw AppError.conflict("The recurring Paystack customer does not match the stored subscription.", "PAYMENT_ACCOUNT_MISMATCH");
    }
    if (verified.customer?.customer_code && remote.customer?.customer_code &&
        verified.customer.customer_code !== remote.customer.customer_code) {
      throw AppError.conflict("The verified transaction belongs to a different Paystack customer.", "PAYMENT_ACCOUNT_MISMATCH");
    }
    if (verified.plan?.plan_code && verified.plan.plan_code !== expectedPlan) {
      throw AppError.conflict("The recurring payment used a different Paystack plan.", "PAYMENT_PLAN_MISMATCH");
    }

    const paidAt = validDate(verified.paid_at) ?? new Date();
    const providerPeriodEnd = validDate(remote.next_payment_date);
    const invoicePeriodEnd = validDate(webhookData.period_end);
    const periodEnd = providerPeriodEnd && providerPeriodEnd > paidAt
      ? providerPeriodEnd
      : invoicePeriodEnd && invoicePeriodEnd > paidAt
        ? invoicePeriodEnd
        : nextMonthlyPeriod(paidAt, subscription.currentPeriodEnd);
    const periodStart = validDate(webhookData.period_start) ?? subscription.currentPeriodEnd ?? paidAt;
    const providerStatus = String(remote.status || "").toLowerCase();
    const cancellationPending = subscription.cancelAtPeriodEnd || ["non-renewing", "cancelled", "completed"].includes(providerStatus);
    const status = cancellationPending
      ? (periodEnd > new Date() ? "CANCEL_AT_PERIOD_END" : "CANCELLED")
      : providerStatus === "attention" ? "PAST_DUE" : "ACTIVE";

    try {
      await prisma.$transaction(async (tx) => {
        const already = await tx.subscriptionPayment.findUnique({ where: { providerReference: reference } });
        if (already) return;
        const latest = await tx.subscription.findUnique({ where: { id: subscription.id } });
        if (!latest) throw AppError.notFound("MAX subscription not found.", "SUBSCRIPTION_NOT_FOUND");
        const isNewerPayment = !latest.currentPeriodStart || paidAt >= latest.currentPeriodStart;
        await tx.subscriptionPayment.create({
          data: {
            subscriptionId: latest.id, provider: "PAYSTACK", environment,
            providerReference: reference, amountMinor: verified.amount, currency: verified.currency,
            status: "SUCCESS", paidAt, periodStart, periodEnd
          }
        });
        if (isNewerPayment) {
          await tx.subscription.update({
            where: { id: latest.id },
            data: {
              tier: remoteTier, status, currentPeriodStart: paidAt, currentPeriodEnd: periodEnd,
              cancelAtPeriodEnd: cancellationPending,
              providerCustomerCode: remote.customer?.customer_code || latest.providerCustomerCode
            }
          });
          if (environment === "LIVE" && status !== "CANCELLED") {
            await tx.user.update({ where: { id: latest.userId }, data: { subscriptionTier: remoteTier } });
          }
        }
      });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && (error as {code?: string}).code === "P2002") {
        const already = await prisma.subscriptionPayment.findUnique({ where: { providerReference: reference } });
        if (already) return { activated: true, alreadyProcessed: true };
      }
      throw error;
    }
    return { activated: true, alreadyProcessed: false };
  },

  async cancelSubscription(userId: string) {
    const subscription = await prisma.subscription.findFirst({
      where: { userId, provider: "PAYSTACK", environment: "LIVE", status: { in: ["ACTIVE", "PAST_DUE", "CANCEL_AT_PERIOD_END"] } },
      orderBy: { createdAt: "desc" },
    });
    if (!subscription) throw AppError.notFound("No active Paystack subscription was found.", "SUBSCRIPTION_NOT_FOUND");
    if (subscription.cancelAtPeriodEnd || subscription.status === "CANCEL_AT_PERIOD_END") return { cancelAtPeriodEnd: true, currentPeriodEnd: subscription.currentPeriodEnd };
    if (!subscription.providerSubscriptionCode || !subscription.providerEmailToken) {
      throw AppError.conflict("Paystack has not supplied the cancellation credentials for this subscription. Contact MAX support so billing can be cancelled safely.", "PAYSTACK_CANCELLATION_UNAVAILABLE");
    }
    await paystackRequest<Record<string, unknown>>("/subscription/disable", {
      method: "POST",
      body: JSON.stringify({ code: subscription.providerSubscriptionCode, token: subscription.providerEmailToken }),
    }, "LIVE");
    const updated = await prisma.subscription.update({
      where: { id: subscription.id },
      data: { cancelAtPeriodEnd: true, status: "CANCEL_AT_PERIOD_END" },
    });
    return { cancelAtPeriodEnd: true, currentPeriodEnd: updated.currentPeriodEnd };
  },

  async handleWebhook(event: PaystackWebhookEvent, environment: BillingEnvironment = "LIVE") {
    const data = event.data ?? {};
    const codes = planCodes(environment);
    const subscriptionCode = data.subscription?.subscription_code || data.subscription_code;
    switch (event.event) {
      case "subscription.create": {
        const email = data.customer?.email || data.email;
        const code = data.subscription_code;
        const planCode = data.plan?.plan_code;
        const tier = (Object.entries(codes).find(([, value]) => value === planCode)?.[0]) as MaxPaidPlanCode | undefined;
        if (typeof email !== "string" || typeof code !== "string" || !tier) break;
        const user = await prisma.user.findFirst({
          where: { email: { equals: email, mode: "insensitive" } },
          select: { id: true }
        });
        if (!user) break;
        const existing = await prisma.subscription.findFirst({
          where: { provider: "PAYSTACK", environment, providerSubscriptionCode: code }
        });
        if (existing) {
          if (existing.userId !== user.id || existing.tier !== tier) {
            throw AppError.conflict("The Paystack subscription does not match its linked MAX account and plan.", "SUBSCRIPTION_ACCOUNT_MISMATCH");
          }
          await prisma.subscription.update({
            where: { id: existing.id },
            data: {
              providerCustomerCode: data.customer?.customer_code || existing.providerCustomerCode,
              providerEmailToken: typeof data.email_token === "string" ? data.email_token : existing.providerEmailToken
            }
          });
          break;
        }
        const recent = await prisma.subscription.findFirst({
          where: {
            userId: user.id, provider: "PAYSTACK", environment, tier,
            providerSubscriptionCode: null,
            status: { in: ["PENDING", "ACTIVE", "PAST_DUE", "CANCEL_AT_PERIOD_END"] },
            createdAt: { gte: new Date(Date.now() - 48 * 60 * 60 * 1000) }
          },
          orderBy: { createdAt: "desc" }
        });
        if (recent) {
          await prisma.subscription.update({
            where: { id: recent.id },
            data: {
              providerSubscriptionCode: code,
              providerCustomerCode: data.customer?.customer_code || recent.providerCustomerCode,
              providerEmailToken: typeof data.email_token === "string" ? data.email_token : recent.providerEmailToken,
              ...(!recent.currentPeriodEnd && validDate(data.next_payment_date) ? { currentPeriodEnd: validDate(data.next_payment_date)! } : {})
            }
          });
        } else {
          await prisma.subscription.create({
            data: {
              userId: user.id, tier, billingInterval: "monthly", status: "PENDING",
              provider: "PAYSTACK", environment,
              providerCustomerCode: data.customer?.customer_code || null,
              providerEmailToken: typeof data.email_token === "string" ? data.email_token : null,
              providerSubscriptionCode: code,
              ...(validDate(data.next_payment_date) ? { currentPeriodEnd: validDate(data.next_payment_date)! } : {})
            }
          });
        }
        break;
      }
      case "charge.success": {
        const reference = data.reference;
        if (typeof reference !== "string") break;
        const initial = await prisma.billingPayment.findUnique({ where: { providerReference: reference } });
        if (initial) await this.verifyAndActivate(reference, data);
        else if (typeof subscriptionCode === "string") await this.verifyRecurringCharge(reference, subscriptionCode, data, environment);
        break;
      }
      case "invoice.update": {
        const reference = data.transaction?.reference || data.reference;
        const paid = data.paid === true || data.paid === 1 || String(data.status).toLowerCase() === "success";
        if (paid && typeof reference === "string" && typeof subscriptionCode === "string") {
          const initial = await prisma.billingPayment.findUnique({ where: { providerReference: reference } });
          if (initial) await this.verifyAndActivate(reference, data);
          else await this.verifyRecurringCharge(reference, subscriptionCode, data, environment);
        }
        break;
      }
      case "invoice.payment_failed": {
        if (typeof subscriptionCode !== "string") break;
        const subscription = await prisma.subscription.findFirst({
          where: { provider: "PAYSTACK", environment, providerSubscriptionCode: subscriptionCode }
        });
        if (!subscription) break;
        const invoiceStart = validDate(data.period_start);
        if (invoiceStart && subscription.currentPeriodStart && invoiceStart <= subscription.currentPeriodStart) break;
        const remote = await paystackRequest<PaystackSubscription>(`/subscription/${encodeURIComponent(subscriptionCode)}`, { method: "GET" }, environment);
        const providerStatus = String(remote.status || "").toLowerCase();
        const paidThrough = !!subscription.currentPeriodEnd && subscription.currentPeriodEnd > new Date();
        const nextStatus = providerStatus === "active" ? "ACTIVE"
          : providerStatus === "attention" ? (paidThrough ? "PAST_DUE" : "CANCELLED")
          : ["non-renewing", "cancelled", "completed"].includes(providerStatus)
            ? (paidThrough ? "CANCEL_AT_PERIOD_END" : "CANCELLED") : null;
        if (!nextStatus) throw AppError.conflict("Paystack did not return a recognised subscription state.", "PAYSTACK_SUBSCRIPTION_STATE_UNAVAILABLE");
        await prisma.subscription.update({
          where: { id: subscription.id },
          data: {
            status: nextStatus,
            cancelAtPeriodEnd: nextStatus === "CANCEL_AT_PERIOD_END"
          }
        });
        break;
      }
      case "subscription.not_renew": {
        if (typeof subscriptionCode !== "string") break;
        const subscription = await prisma.subscription.findFirst({
          where: { provider: "PAYSTACK", environment, providerSubscriptionCode: subscriptionCode }
        });
        if (!subscription || !["ACTIVE", "PAST_DUE", "CANCEL_AT_PERIOD_END"].includes(subscription.status)) break;
        const remote = await paystackRequest<PaystackSubscription>(`/subscription/${encodeURIComponent(subscriptionCode)}`, { method: "GET" }, environment);
        const providerStatus = String(remote.status || "").toLowerCase();
        if (providerStatus === "active") break;
        const paidThrough = !!subscription.currentPeriodEnd && subscription.currentPeriodEnd > new Date();
        const nextStatus = ["cancelled", "completed"].includes(providerStatus) && !paidThrough
          ? "CANCELLED" : paidThrough ? "CANCEL_AT_PERIOD_END" : "CANCELLED";
        await prisma.subscription.update({
          where: { id: subscription.id },
          data: { status: nextStatus, cancelAtPeriodEnd: nextStatus === "CANCEL_AT_PERIOD_END" }
        });
        break;
      }
      case "subscription.disable": {
        if (typeof subscriptionCode !== "string") break;
        const subscription = await prisma.subscription.findFirst({
          where: { provider: "PAYSTACK", environment, providerSubscriptionCode: subscriptionCode }
        });
        if (!subscription) break;
        const remote = await paystackRequest<PaystackSubscription>(`/subscription/${encodeURIComponent(subscriptionCode)}`, { method: "GET" }, environment);
        const providerStatus = String(remote.status || "").toLowerCase();
        const paidThrough = !!subscription.currentPeriodEnd && subscription.currentPeriodEnd > new Date();
        const nextStatus = providerStatus === "active" ? "ACTIVE"
          : providerStatus === "attention" ? "PAST_DUE"
          : ["non-renewing", "cancelled", "completed"].includes(providerStatus)
            ? (paidThrough ? "CANCEL_AT_PERIOD_END" : "CANCELLED") : null;
        if (!nextStatus) throw AppError.conflict("Paystack did not return a recognised subscription state.", "PAYSTACK_SUBSCRIPTION_STATE_UNAVAILABLE");
        await prisma.subscription.update({
          where: { id: subscription.id },
          data: { status: nextStatus, cancelAtPeriodEnd: nextStatus === "CANCEL_AT_PERIOD_END" }
        });
        break;
      }
      default:
        break;
    }
  }
};
