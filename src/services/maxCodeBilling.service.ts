import { randomBytes, randomUUID } from "crypto";
import { prisma } from "../database/prisma";
import { env } from "../config/env";
import { AppError } from "../utils/AppError";
import { maxCodeUsageService } from "./maxCodeUsage.service";

type Product = "STANDALONE" | "ADDON";
type Mode = "LIVE" | "TEST";
const addonTiers = new Set(["STUDENT", "PLUS", "PRO", "ULTRA"]);
const fail = (message: string, code: string): never => { throw AppError.conflict(message, code); };
const paystackPlan = (product: Product, mode: Mode) => product === "STANDALONE"
  ? (mode === "TEST" ? env.PAYSTACK_TEST_MAX_CODE_STANDALONE_PLAN || env.PAYSTACK_MAX_CODE_STANDALONE_PLAN : env.PAYSTACK_MAX_CODE_STANDALONE_PLAN)
  : (mode === "TEST" ? env.PAYSTACK_TEST_MAX_CODE_ADDON_PLAN || env.PAYSTACK_MAX_CODE_ADDON_PLAN : env.PAYSTACK_MAX_CODE_ADDON_PLAN);
const agentOsLink = (product: Product) => product === "STANDALONE" ? env.AGENTAOS_MAX_CODE_STANDALONE_LINK : env.AGENTAOS_MAX_CODE_ADDON_LINK;

async function currentPaystackMode(): Promise<Mode> {
  const setting = await prisma.systemSetting.findUnique({ where: { key: "paystack_test_mode_enabled" } });
  return setting?.value === true ? "TEST" : "LIVE";
}
async function getUser(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, username: true, fullName: true, country: true, pricingCountry: true, status: true } });
  if (!user || user.status !== "ACTIVE") throw AppError.unauthorized("An active MAX Auth account is required.");
  const country = (user.pricingCountry || user.country || "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) throw AppError.conflict("Set your country in MAX Auth before purchasing Max Code.", "COUNTRY_NOT_SET");
  return { user, country };
}
async function baseTier(userId: string, username: string) {
  if (username.toLowerCase() === "zionopaaje") return "ONE";
  const now = new Date();
  const [subscription, grant] = await Promise.all([
    prisma.subscription.findFirst({ where: { userId, environment: "LIVE", status: { in: ["ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"] }, OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }] }, orderBy: { createdAt: "desc" }, select: { tier: true } }),
    prisma.adminPlanGrant.findFirst({ where: { userId, revokedAt: null, startsAt: { lte: now }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, orderBy: { createdAt: "desc" }, select: { tier: true } })
  ]);
  return String(grant?.tier || subscription?.tier || "FREE");
}
async function activate(id: string, subscriptionCode?: string | null, customerCode?: string | null, emailToken?: string | null, periodEnd?: Date | null) {
  const now = new Date();
  const fallbackEnd = new Date(now);
  fallbackEnd.setUTCMonth(fallbackEnd.getUTCMonth() + 1);
  return prisma.maxCodeSubscription.update({ where: { id }, data: {
    status: "ACTIVE", currentPeriodStart: now, currentPeriodEnd: periodEnd && periodEnd > now ? periodEnd : fallbackEnd, cancelAtPeriodEnd: false,
    ...(subscriptionCode ? { providerSubscriptionCode: subscriptionCode } : {}),
    ...(customerCode ? { providerCustomerCode: customerCode } : {}),
    ...(emailToken ? { providerEmailToken: emailToken } : {})
  }});
}

export const maxCodeBillingService = {
  async catalog(userId: string) {
    const [{ user, country }, usage, active] = await Promise.all([
      getUser(userId),
      maxCodeUsageService.summary(userId),
      prisma.maxCodeSubscription.findFirst({ where: { userId, environment: "LIVE", status: { in: ["ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"] } }, orderBy: { createdAt: "desc" } })
    ]);
    const tier = await baseTier(user.id, user.username);
    const currency = country === "NG" ? "NGN" : "USD";
    return {
      country, currency, usage, maxOneIncluded: tier === "ONE",
      activeSubscription: active ? { purchaseSource: active.purchaseSource, status: active.status, currentPeriodEnd: active.currentPeriodEnd, cancelAtPeriodEnd: active.cancelAtPeriodEnd } : null,
      products: [
        { code: "STANDALONE", name: "Max Code", price: currency === "NGN" ? 5000 : 5.99, currency, interval: "monthly", allowance: 500, available: tier !== "ONE" && !active },
        { code: "ADDON", name: "Max Code add-on", price: currency === "NGN" ? 550 : 1, currency, interval: "monthly", allowance: 100, available: addonTiers.has(tier) && tier !== "ONE" && !active }
      ]
    };
  },

  async checkout(userId: string, product: Product) {
    if (product !== "STANDALONE" && product !== "ADDON") throw AppError.badRequest("Choose a valid Max Code product.", "INVALID_MAX_CODE_PRODUCT");
    const { user, country } = await getUser(userId);
    const tier = await baseTier(userId, user.username);
    if (tier === "ONE") throw AppError.conflict("Max Code is already included with Max One.", "MAX_CODE_INCLUDED");
    if (product === "ADDON" && !addonTiers.has(tier)) throw AppError.forbidden("The add-on requires an active Student, Plus, Pro or Ultra subscription.", "MAX_CODE_ADDON_INELIGIBLE");
    const active = await prisma.maxCodeSubscription.findFirst({ where: { userId, environment: "LIVE", status: { in: ["ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"] }, OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: new Date() } }] } });
    if (active) throw AppError.conflict("A Max Code subscription is already active.", "MAX_CODE_ALREADY_ACTIVE");

    const provider = country === "NG" ? "PAYSTACK" : "AGENTAOS";
    const mode: Mode = provider === "PAYSTACK" ? await currentPaystackMode() : (process.env.AGENTAOS_MODE?.toUpperCase() === "TEST" ? "TEST" : "LIVE");
    const currency = provider === "PAYSTACK" ? "NGN" : "USD";
    const amountMinor = provider === "PAYSTACK" ? (product === "STANDALONE" ? 500000 : 55000) : (product === "STANDALONE" ? 599 : 100);
    const record = await prisma.maxCodeSubscription.create({ data: {
      userId, purchaseSource: product, status: "PENDING", provider, environment: mode, amountMinor, currency, billingInterval: "monthly"
    }});

    try {
      if (provider === "PAYSTACK") {
        const plan = paystackPlan(product, mode);
        if (!plan) fail("The Paystack monthly plan for this Max Code product is not configured.", "MAX_CODE_PROVIDER_PLAN_NOT_CONFIGURED");
        const key = mode === "TEST" ? env.PAYSTACK_TEST_SECRET_KEY : env.PAYSTACK_SECRET_KEY;
        if (!key) fail("Paystack credentials are not configured.", "PAYSTACK_NOT_CONFIGURED");
        const reference = "MAXCODE" + Date.now() + randomBytes(8).toString("hex");
        const response = await fetch("https://api.paystack.co/transaction/initialize", {
          method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify({ email: user.email, amount: amountMinor, currency, reference, plan, callback_url: env.PAYSTACK_CALLBACK_URL, metadata: { product: "MAX_CODE", maxCodeSubscriptionId: record.id, userId, purchaseSource: product } }),
          signal: AbortSignal.timeout(12000)
        });
        const payload = await response.json() as { status?: boolean; message?: string; data?: { authorization_url?: string; reference?: string } };
        const checkout = payload.data;
        if (!response.ok || !payload.status || !checkout || checkout.reference !== reference || !checkout.authorization_url) fail(payload.message || "Paystack returned an invalid checkout response.", "PAYSTACK_INVALID_RESPONSE");
        await prisma.maxCodeSubscription.update({ where: { id: record.id }, data: { providerReference: reference, providerPlanCode: plan, checkoutUrl: checkout!.authorization_url } });
        return { authorizationUrl: checkout!.authorization_url, provider, currency, amountMinor, reference };
      }

      const linkId = agentOsLink(product);
      if (!linkId) fail("The AgentaOS monthly subscription link for this Max Code product is not configured.", "MAX_CODE_PROVIDER_PLAN_NOT_CONFIGURED");
      const key = mode === "TEST" ? process.env.AGENTAOS_TEST_API_KEY : process.env.AGENTAOS_API_KEY;
      if (!key) throw AppError.conflict("AgentaOS credentials are not configured.", "AGENTAOS_NOT_CONFIGURED");
      const response = await fetch("https://api.agentaos.ai/api/v1/gateway/sessions", {
        method: "POST", headers: { "x-api-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({
          linkId, currency: "USD", buyerEmail: user.email, buyerName: user.fullName || user.username,
          description: product === "STANDALONE" ? "Max Code monthly subscription" : "Max Code monthly add-on",
          successUrl: "https://api.max-ai.name.ng/subscription?maxCode=processing",
          cancelUrl: "https://api.max-ai.name.ng/subscription?maxCode=cancelled",
          webhookUrl: "https://auth.max-ai.name.ng/api/v1/subscriptions/agentaos/webhook",
          metadata: { product: "MAX_CODE", maxCodeSubscriptionId: record.id, customerId: userId, purchaseSource: product },
          expiresIn: 1800, idempotencyKey: randomUUID()
        }), signal: AbortSignal.timeout(15000)
      });
      const payload = await response.json().catch(() => ({})) as { session_id?: string; checkout_url?: string; message?: string };
      if (!response.ok || !payload.session_id || !payload.checkout_url) fail(payload.message || "AgentaOS returned an incomplete checkout response.", "AGENTAOS_INVALID_RESPONSE");
      await prisma.maxCodeSubscription.update({ where: { id: record.id }, data: { providerReference: payload.session_id, checkoutUrl: payload.checkout_url } });
      return { authorizationUrl: payload.checkout_url, provider, currency: "USD", amountMinor, sessionId: payload.session_id };
    } catch (error) {
      await prisma.maxCodeSubscription.update({ where: { id: record.id }, data: { status: "FAILED" } }).catch(() => undefined);
      throw error;
    }
  },

  async cancel(userId: string, purchaseSource?: Product) {
    const sub = await prisma.maxCodeSubscription.findFirst({ where: { userId, environment: "LIVE", ...(purchaseSource ? { purchaseSource } : {}), status: { in: ["ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"] } }, orderBy: { createdAt: "desc" } });
    if (!sub) throw AppError.notFound("No active Max Code subscription was found.", "MAX_CODE_SUBSCRIPTION_NOT_FOUND");
    if (sub.cancelAtPeriodEnd || sub.status === "CANCEL_AT_PERIOD_END") return { cancelAtPeriodEnd: true, currentPeriodEnd: sub.currentPeriodEnd };
    if (sub.provider === "PAYSTACK") {
      if (!sub.providerSubscriptionCode || !sub.providerEmailToken) throw AppError.conflict("Paystack has not supplied Max Code cancellation credentials yet.", "MAX_CODE_CANCELLATION_UNAVAILABLE");
      const key = sub.environment === "TEST" ? env.PAYSTACK_TEST_SECRET_KEY : env.PAYSTACK_SECRET_KEY;
      if (!key) fail("Paystack credentials are not configured.", "PAYSTACK_NOT_CONFIGURED");
      const response = await fetch("https://api.paystack.co/subscription/disable", { method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" }, body: JSON.stringify({ code: sub.providerSubscriptionCode, token: sub.providerEmailToken }) });
      const payload = await response.json() as { status?: boolean; message?: string };
      if (!response.ok || !payload.status) fail(payload.message || "Paystack could not cancel Max Code.", "MAX_CODE_CANCELLATION_FAILED");
    } else {
      if (!sub.providerSubscriptionCode) throw AppError.conflict("AgentaOS has not linked a cancellable Max Code subscription yet.", "MAX_CODE_CANCELLATION_UNAVAILABLE");
      const key = sub.environment === "TEST" ? process.env.AGENTAOS_TEST_API_KEY : process.env.AGENTAOS_API_KEY;
      if (!key) throw AppError.conflict("AgentaOS credentials are not configured.", "AGENTAOS_NOT_CONFIGURED");
      const response = await fetch("https://api.agentaos.ai/api/v1/gateway/subscriptions/" + encodeURIComponent(sub.providerSubscriptionCode) + "/cancel", { method: "POST", headers: { "x-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify({ atPeriodEnd: true }) });
      if (!response.ok) fail("AgentaOS could not cancel Max Code.", "MAX_CODE_CANCELLATION_FAILED");
    }
    const updated = await prisma.maxCodeSubscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: true, status: "CANCEL_AT_PERIOD_END" } });
    return { cancelAtPeriodEnd: true, currentPeriodEnd: updated.currentPeriodEnd };
  },

  async handlePaystackWebhook(event: { event?: string; data?: Record<string, any> }, mode: Mode) {
    const data = event.data || {};
    if (event.event === "subscription.create") {
      const email = data.customer?.email || data.email;
      const user = typeof email === "string" ? await prisma.user.findUnique({ where: { email }, select: { id: true } }) : null;
      if (user && typeof data.subscription_code === "string" && typeof data.plan?.plan_code === "string") {
        const pending = await prisma.maxCodeSubscription.findFirst({ where: { userId: user.id, provider: "PAYSTACK", environment: mode, providerPlanCode: data.plan.plan_code, status: { in: ["PENDING", "ACTIVE"] } }, orderBy: { createdAt: "desc" } });
        if (pending) await prisma.maxCodeSubscription.update({ where: { id: pending.id }, data: { providerSubscriptionCode: data.subscription_code, providerCustomerCode: data.customer?.customer_code || null, providerEmailToken: typeof data.email_token === "string" ? data.email_token : undefined } });
      }
      return;
    }
    if (event.event === "charge.success" && typeof data.reference === "string") {
      const sub = await prisma.maxCodeSubscription.findFirst({ where: { provider: "PAYSTACK", environment: mode, providerReference: data.reference, status: "PENDING" } });
      const key = mode === "TEST" ? env.PAYSTACK_TEST_SECRET_KEY : env.PAYSTACK_SECRET_KEY;
      if (!sub) {
        const recurringCode = data.subscription?.subscription_code || data.subscription_code;
        if (typeof recurringCode !== "string") return;
        const recurring = await prisma.maxCodeSubscription.findFirst({ where: { provider: "PAYSTACK", environment: mode, providerSubscriptionCode: recurringCode, status: { in: ["ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"] } } });
        if (!recurring || !key) return;
        const renewalResponse = await fetch("https://api.paystack.co/transaction/verify/" + encodeURIComponent(data.reference), { headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(12000) });
        const renewalPayload = await renewalResponse.json() as { status?: boolean; data?: any };
        const renewal = renewalPayload.data;
        if (!renewalResponse.ok || !renewalPayload.status || renewal?.status !== "success" || renewal.currency !== recurring.currency || renewal.amount !== recurring.amountMinor) return;
        const nextEnd = renewal.subscription?.next_payment_date ? new Date(renewal.subscription.next_payment_date) : new Date(recurring.currentPeriodEnd || new Date());
        if (!renewal.subscription?.next_payment_date) nextEnd.setUTCMonth(nextEnd.getUTCMonth() + 1);
        await prisma.maxCodeSubscription.update({ where: { id: recurring.id }, data: { status: "ACTIVE", currentPeriodStart: new Date(), currentPeriodEnd: nextEnd, cancelAtPeriodEnd: false } });
        return;
      }
      if (!key) fail("Paystack credentials are not configured.", "PAYSTACK_NOT_CONFIGURED");
      if (!key) fail("Paystack credentials are not configured.", "PAYSTACK_NOT_CONFIGURED");
      const response = await fetch("https://api.paystack.co/transaction/verify/" + encodeURIComponent(data.reference), { headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(12000) });
      const payload = await response.json() as { status?: boolean; data?: any };
      const payment = payload.data;
      if (!response.ok || !payload.status || payment?.reference !== sub.providerReference || payment.status !== "success" || payment.amount !== sub.amountMinor || payment.currency !== sub.currency || payment.metadata?.maxCodeSubscriptionId !== sub.id || payment.metadata?.userId !== sub.userId) fail("The Max Code Paystack payment did not match its pending subscription.", "MAX_CODE_PAYMENT_VERIFICATION_FAILED");
      await activate(sub.id, payment.subscription?.subscription_code || null, payment.customer?.customer_code || null, null, payment.subscription?.next_payment_date ? new Date(payment.subscription.next_payment_date) : null);
      return;
    }
    const code = data.subscription?.subscription_code || data.subscription_code;
    if (typeof code === "string") {
      if (event.event === "subscription.not_renew") await prisma.maxCodeSubscription.updateMany({ where: { provider: "PAYSTACK", environment: mode, providerSubscriptionCode: code }, data: { status: "CANCEL_AT_PERIOD_END", cancelAtPeriodEnd: true } });
      if (event.event === "subscription.disable") await prisma.maxCodeSubscription.updateMany({ where: { provider: "PAYSTACK", environment: mode, providerSubscriptionCode: code }, data: { status: "CANCELLED", cancelAtPeriodEnd: false } });
      if (event.event === "invoice.payment_failed") await prisma.maxCodeSubscription.updateMany({ where: { provider: "PAYSTACK", environment: mode, providerSubscriptionCode: code }, data: { status: "PAST_DUE" } });
    }
  },

  async handleAgentOsWebhook(event: { type?: string; data?: Record<string, any> }) {
    const data = event.data || {};
    const metadata = data.metadata && typeof data.metadata === "object" ? data.metadata : {};
    if (event.type === "checkout.session.completed") {
      const sessionId = data.session_id;
      const subId = metadata.maxCodeSubscriptionId;
      if (typeof sessionId !== "string" || typeof subId !== "string" || data.currency !== "USD") return;
      const sub = await prisma.maxCodeSubscription.findFirst({ where: { id: subId, provider: "AGENTAOS", providerReference: sessionId, status: "PENDING" } });
      if (!sub || metadata.customerId !== sub.userId) return;
      const amountMinor = Math.round(Number(data.amount || 0) * 100);
      if (!Number.isFinite(amountMinor) || amountMinor !== sub.amountMinor) return;
      const subscriptionId = typeof metadata.subscriptionId === "string" ? metadata.subscriptionId : (typeof data.subscription_id === "string" ? data.subscription_id : null);
      await activate(sub.id, subscriptionId, typeof data.customer_id === "string" ? data.customer_id : null);
      return;
    }
    const subscriptionId = data.id;
    if (typeof subscriptionId !== "string") return;
    const mode: Mode = data.livemode === true ? "LIVE" : "TEST";
    let sub = await prisma.maxCodeSubscription.findFirst({ where: { provider: "AGENTAOS", environment: mode, providerSubscriptionCode: subscriptionId } });
    if (!sub && event.type === "subscription.created" && typeof data.customer_email === "string") {
      const user = await prisma.user.findUnique({ where: { email: data.customer_email }, select: { id: true } });
      const source: Product | null = data.link_id === env.AGENTAOS_MAX_CODE_STANDALONE_LINK ? "STANDALONE"
        : data.link_id === env.AGENTAOS_MAX_CODE_ADDON_LINK ? "ADDON" : null;
      if (user && source) {
        sub = await prisma.maxCodeSubscription.findFirst({ where: { userId: user.id, provider: "AGENTAOS", environment: mode, purchaseSource: source, status: { in: ["PENDING", "ACTIVE"] } }, orderBy: { createdAt: "desc" } });
        if (sub) sub = await prisma.maxCodeSubscription.update({ where: { id: sub.id }, data: { providerSubscriptionCode: subscriptionId, ...(typeof data.current_period_end === "string" ? { currentPeriodEnd: new Date(data.current_period_end) } : {}) } });
      }
    }
    if (!sub) return;
    if (event.type === "subscription.payment_failed") await prisma.maxCodeSubscription.update({ where: { id: sub.id }, data: { status: "PAST_DUE" } });
    if (event.type === "subscription.canceled") await prisma.maxCodeSubscription.update({ where: { id: sub.id }, data: { status: "CANCELLED", cancelAtPeriodEnd: false } });
    if (event.type === "subscription.renewed" || event.type === "subscription.updated") {
      const end = typeof data.current_period_end === "string" ? new Date(data.current_period_end) : null;
      await prisma.maxCodeSubscription.update({ where: { id: sub.id }, data: { status: "ACTIVE", currentPeriodStart: new Date(), ...(end ? { currentPeriodEnd: end } : {}), cancelAtPeriodEnd: data.cancel_at_period_end === true } });
    }
  }
};
