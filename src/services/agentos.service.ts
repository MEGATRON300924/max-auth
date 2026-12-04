import { createHmac, randomUUID, timingSafeEqual } from "crypto";
import { prisma } from "../database/prisma";
import { MAX_PLAN_CATALOG, MaxPaidPlanCode } from "../config/planCatalog";
import { AppError } from "../utils/AppError";

type AgentOsMode = "LIVE" | "TEST";
type AgentOsEvent = { id?: string; type?: string; business?: string; data?: Record<string, any> };

function mode(): AgentOsMode {
  return process.env.AGENTAOS_MODE?.toUpperCase() === "TEST" ? "TEST" : "LIVE";
}
function apiKey(environment: AgentOsMode) {
  const key = environment === "TEST"
    ? process.env.AGENTAOS_TEST_API_KEY
    : process.env.AGENTAOS_API_KEY;
  if (!key) throw AppError.conflict(`AgentaOS ${environment.toLowerCase()} API key is not configured.`, "AGENTAOS_NOT_CONFIGURED");
  return key;
}
function planLinks(): Record<MaxPaidPlanCode, string> {
  return {
    STUDENT: process.env.AGENTAOS_PLAN_STUDENT || "",
    PLUS: process.env.AGENTAOS_PLAN_PLUS || "",
    PRO: process.env.AGENTAOS_PLAN_PRO || "",
    ULTRA: process.env.AGENTAOS_PLAN_ULTRA || "",
    ONE: process.env.AGENTAOS_PLAN_ONE || "",
  };
}
function tierForLink(linkId: unknown): MaxPaidPlanCode | null {
  if (typeof linkId !== "string") return null;
  return (Object.entries(planLinks()).find(([, value]) => value && value === linkId)?.[0] as MaxPaidPlanCode | undefined) ?? null;
}
function safeSignatureEqual(expected: Buffer, suppliedHex: string) {
  if (!/^[a-f0-9]{64}$/i.test(suppliedHex)) return false;
  const supplied = Buffer.from(suppliedHex, "hex");
  return supplied.length === expected.length && timingSafeEqual(expected, supplied);
}

export function verifyAgentOsWebhook(rawBody: Buffer | undefined, signature: string | undefined, secret = process.env.AGENTAOS_WEBHOOK_SECRET, now = Math.floor(Date.now() / 1000)) {
  if (!Buffer.isBuffer(rawBody) || !signature || !secret) return false;
  const parts: Record<string, string> = {};
  for (const item of signature.split(",")) {
    const index = item.indexOf("=");
    if (index > 0) parts[item.slice(0, index).trim()] = item.slice(index + 1).trim();
  }
  if (!/^\d+$/.test(parts.t || "") || !parts.v1) return false;
  const timestamp = Number(parts.t);
  if (timestamp > now || now - timestamp > 300) return false;
  const expected = createHmac("sha256", secret).update(String(timestamp) + ".").update(rawBody).digest();
  return safeSignatureEqual(expected, parts.v1);
}

async function agentOsRequest<T>(path: string, body?: Record<string, unknown>, environment: AgentOsMode = mode()): Promise<T> {
  const response = await fetch(`https://api.agentaos.ai/api/v1${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      "x-api-key": apiKey(environment),
      "Content-Type": "application/json",
      ...(body?.idempotencyKey ? { "Idempotency-Key": String(body.idempotencyKey) } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, any>;
  if (!response.ok) {
    throw AppError.conflict(
      typeof payload.message === "string" ? payload.message : "AgentaOS could not complete the payment request.",
      "AGENTAOS_REQUEST_FAILED",
    );
  }
  return payload as T;
}

export const agentOsService = {
  async initializeCheckout(userId: string, planCode: string) {
    if (!Object.prototype.hasOwnProperty.call(planLinks(), planCode)) throw AppError.badRequest("Choose a valid MAX paid plan.", "INVALID_PLAN");
    const tier = planCode as MaxPaidPlanCode;
    const linkId = planLinks()[tier];
    if (!linkId) throw AppError.conflict(`The AgentaOS USD subscription link for MAX ${tier} is not configured.`, "AGENTAOS_PLAN_NOT_CONFIGURED");

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, fullName: true, username: true, status: true },
    });
    if (!user || user.status !== "ACTIVE") throw AppError.unauthorized("An active MAX Auth account is required.");

    const environment = mode();
    const session = await agentOsRequest<{
      session_id?: string;
      checkout_url?: string;
      status?: string;
    }>("/gateway/sessions", {
      // The payment link owns its settlement currency (the current MAX links
      // are USDC). Do not send a conflicting currency override here.
      linkId,
      buyerEmail: user.email,
      buyerName: user.fullName || user.username,
      description: `MAX ${MAX_PLAN_CATALOG[tier].name} monthly subscription`,
      successUrl: "https://api.max-ai.name.ng/subscription?payment=processing",
      cancelUrl: "https://api.max-ai.name.ng/subscription?payment=cancelled",
      webhookUrl: "https://auth.max-ai.name.ng/api/v1/subscriptions/agentaos/webhook",
      metadata: {
        product: "MAX_AI",
        customerId: user.id,
        username: user.username,
        planCode: tier,
        billingInterval: "monthly",
      },
      expiresIn: 1800,
      idempotencyKey: randomUUID(),
    }, environment);

    if (!session.session_id || !session.checkout_url) {
      throw AppError.conflict("AgentaOS returned an incomplete checkout response.", "AGENTAOS_INVALID_RESPONSE");
    }

    const amountMinor = Math.round(MAX_PLAN_CATALOG[tier].monthly.USD * 100);
    await prisma.billingPayment.create({
      data: {
        userId: user.id,
        provider: "AGENTAOS",
        environment,
        providerReference: session.session_id,
        amountMinor,
        currency: "USDC",
        tier,
        billingInterval: "monthly",
        status: "PENDING",
        checkoutUrl: session.checkout_url,
      },
    });

    return { authorizationUrl: session.checkout_url, checkoutUrl: session.checkout_url, sessionId: session.session_id, provider: "AGENTAOS", currency: "USD" };
  },

  async cancelSubscription(userId: string) {
    const subscription = await prisma.subscription.findFirst({
      where: { userId, provider: "AGENTAOS", environment: "LIVE", status: { in: ["ACTIVE", "PAST_DUE", "CANCEL_AT_PERIOD_END"] } },
      orderBy: { createdAt: "desc" },
    });
    if (!subscription) throw AppError.notFound("No active AgentOS subscription was found.", "SUBSCRIPTION_NOT_FOUND");
    if (subscription.cancelAtPeriodEnd || subscription.status === "CANCEL_AT_PERIOD_END") return { cancelAtPeriodEnd: true, currentPeriodEnd: subscription.currentPeriodEnd };
    if (!subscription.providerSubscriptionCode) throw AppError.conflict("AgentOS has not linked a cancellable subscription to this MAX account yet.", "AGENTAOS_CANCELLATION_UNAVAILABLE");
    await agentOsRequest<Record<string, unknown>>(
      `/gateway/subscriptions/${encodeURIComponent(subscription.providerSubscriptionCode)}/cancel`,
      { atPeriodEnd: true },
      "LIVE",
    );
    const updated = await prisma.subscription.update({
      where: { id: subscription.id },
      data: { cancelAtPeriodEnd: true, status: "CANCEL_AT_PERIOD_END" },
    });
    return { cancelAtPeriodEnd: true, currentPeriodEnd: updated.currentPeriodEnd };
  },

  async handleWebhook(event: AgentOsEvent) {
    const data = event.data ?? {};
    const liveMode = data.livemode === true;
    const environment: AgentOsMode = liveMode ? "LIVE" : "TEST";

    switch (event.type) {
      case "checkout.session.completed": {
        const sessionId = data.session_id;
        const metadata = data.metadata && typeof data.metadata === "object" ? data.metadata : {};
        const subscriptionId = typeof metadata.subscriptionId === "string" ? metadata.subscriptionId : null;
        const customerId = typeof metadata.customerId === "string" ? metadata.customerId : null;
        const renewal = metadata.subscriptionCycle === true;
        // AgentaOS currently reports the configured MAX payment-link currency
        // as USDC. Accept USD as well for legacy links, but persist the actual
        // provider-reported currency rather than silently labelling USDC as USD.
        const paymentCurrency = typeof data.currency === "string" ? data.currency.toUpperCase() : "";
        if (typeof sessionId !== "string" || !["USD", "USDC"].includes(paymentCurrency)) return;
        const existingPayment = await prisma.billingPayment.findUnique({ where: { providerReference: sessionId } });
        const existingSubscription = subscriptionId
          ? await prisma.subscription.findFirst({ where: { providerSubscriptionCode: subscriptionId, provider: "AGENTAOS" } })
          : null;
        const tier = (typeof metadata.planCode === "string" && Object.prototype.hasOwnProperty.call(MAX_PLAN_CATALOG, metadata.planCode)
          ? metadata.planCode
          : existingPayment?.tier ?? existingSubscription?.tier) as MaxPaidPlanCode | undefined;
        const userId = customerId || existingPayment?.userId || existingSubscription?.userId;
        if (!tier || !userId || !Object.prototype.hasOwnProperty.call(planLinks(), tier)) return;

        // First purchases must match the pending server-created checkout record.
        // Renewal events are matched through the AgentaOS subscription ID.
        if (!renewal && (!existingPayment || existingPayment.userId !== userId || existingPayment.tier !== tier || existingPayment.environment !== environment)) return;
        if (renewal && !existingSubscription) return;
        const paidAt = new Date();
        const amountMinor = Math.round(Number(data.amount || 0) * 100);
        if (!Number.isFinite(amountMinor) || amountMinor < 0) return;

        await prisma.$transaction(async (tx) => {
          if (existingPayment) {
            await tx.billingPayment.update({
              where: { providerReference: sessionId },
              data: { status: "SUCCESS", paidAt },
            });
          } else {
            await tx.billingPayment.create({
              data: {
                userId,
                provider: "AGENTAOS",
                environment,
                providerReference: sessionId,
                amountMinor,
                currency: paymentCurrency,
                tier,
                billingInterval: "monthly",
                status: "SUCCESS",
                paidAt,
              },
            });
          }

          if (environment === "LIVE") {
            await tx.user.update({ where: { id: userId }, data: { subscriptionTier: tier } });
          }
          if (subscriptionId || existingSubscription) {
            const nextMonthlyPeriodEnd = new Date(paidAt);
            nextMonthlyPeriodEnd.setUTCMonth(nextMonthlyPeriodEnd.getUTCMonth() + 1);
            const periodEnd = existingSubscription?.currentPeriodEnd && existingSubscription.currentPeriodEnd > paidAt
              ? existingSubscription.currentPeriodEnd
              : nextMonthlyPeriodEnd;
            const subscriptionData = {
              tier,
              billingInterval: "monthly",
              status: "ACTIVE",
              provider: "AGENTAOS",
              environment,
              currentPeriodStart: paidAt,
              currentPeriodEnd: periodEnd,
              cancelAtPeriodEnd: false,
              ...(subscriptionId ? { providerSubscriptionCode: subscriptionId } : {}),
            };
            if (existingSubscription) await tx.subscription.update({ where: { id: existingSubscription.id }, data: subscriptionData });
            else await tx.subscription.create({ data: { userId, ...subscriptionData } });
          }
        });
        break;
      }
      case "subscription.created":
      case "subscription.renewed":
      case "subscription.updated":
      case "subscription.payment_failed":
      case "subscription.canceled": {
        const subscriptionId = data.id;
        if (typeof subscriptionId !== "string") return;
        let subscription = await prisma.subscription.findFirst({
          where: { provider: "AGENTAOS", providerSubscriptionCode: subscriptionId },
        });
        if (!subscription && typeof data.customer_email === "string") {
          const user = await prisma.user.findUnique({ where: { email: data.customer_email }, select: { id: true } });
          const tier = tierForLink(data.link_id);
          if (user && tier && event.type === "subscription.created") {
            subscription = await prisma.subscription.create({
              data: {
                userId: user.id, provider: "AGENTAOS", environment, providerSubscriptionCode: subscriptionId,
                tier, billingInterval: "monthly", status: "PENDING",
              },
            });
          }
        }
        if (!subscription) return;
        const tier = tierForLink(data.link_id) || subscription.tier as MaxPaidPlanCode;
        // AgentaOS emits subscription.created only once the subscription is
        // active or trialing. Treat it as an entitlement event instead of
        // leaving first-time subscribers stuck in PENDING.
        const status = event.type === "subscription.created"
          ? (data.status === "active" || data.status === "trialing" || !data.status ? "ACTIVE" : "PENDING")
          : event.type === "subscription.payment_failed" ? "PAST_DUE"
          : event.type === "subscription.canceled" ? "CANCELLED"
          : data.status === "trialing" || data.status === "active" ? "ACTIVE"
          : data.status === "past_due" || data.status === "unpaid" ? "PAST_DUE"
          : subscription.status;
        const periodEnd = typeof data.current_period_end === "string" ? new Date(data.current_period_end) : subscription.currentPeriodEnd;
        await prisma.$transaction(async (tx) => {
          await tx.subscription.update({
            where: { id: subscription!.id },
            data: {
              tier,
              status,
              environment,
              cancelAtPeriodEnd: data.cancel_at_period_end === true,
              ...(periodEnd ? { currentPeriodEnd: periodEnd } : {}),
              ...(event.type === "subscription.renewed" ? { currentPeriodStart: new Date() } : {}),
            },
          });
          if (environment === "LIVE" && status === "ACTIVE") {
            await tx.user.update({ where: { id: subscription!.userId }, data: { subscriptionTier: tier } });
          }
          if (environment === "LIVE" && status === "CANCELLED") {
            await tx.user.update({ where: { id: subscription!.userId }, data: { subscriptionTier: "FREE" } });
          }
        });
        break;
      }
      default:
        // Ignore valid AgentaOS events that do not affect MAX subscription access.
        break;
    }
  },
};
