import { randomBytes, randomUUID } from "crypto";
import { prisma } from "../database/prisma";
import { env } from "../config/env";
import { AppError } from "../utils/AppError";
import { maxCodeUsageService } from "./maxCodeUsage.service";
import { resolveSubscriptionEntitlement } from "./subscriptionEntitlement.service";

type Product = "STANDALONE" | "ADDON";
type Mode = "LIVE" | "TEST";
const addonTiers = new Set(["STUDENT", "PLUS", "PRO", "ULTRA"]);
const fail = (message: string, code: string): never => { throw AppError.conflict(message, code); };
const paystackPlan = (product: Product, mode: Mode) => product === "STANDALONE"
  ? (mode === "TEST" ? env.PAYSTACK_TEST_MAX_CODE_STANDALONE_PLAN || env.PAYSTACK_MAX_CODE_STANDALONE_PLAN : env.PAYSTACK_MAX_CODE_STANDALONE_PLAN)
  : (mode === "TEST" ? env.PAYSTACK_TEST_MAX_CODE_ADDON_PLAN || env.PAYSTACK_MAX_CODE_ADDON_PLAN : env.PAYSTACK_MAX_CODE_ADDON_PLAN);
const agentOsLink = (product: Product, mode: Mode) => product === "STANDALONE"
  ? (mode === "TEST" ? env.AGENTAOS_TEST_MAX_CODE_STANDALONE_LINK : env.AGENTAOS_MAX_CODE_STANDALONE_LINK)
  : (mode === "TEST" ? env.AGENTAOS_TEST_MAX_CODE_ADDON_LINK : env.AGENTAOS_MAX_CODE_ADDON_LINK);

async function currentPaystackMode(): Promise<Mode> {
  const setting = await prisma.systemSetting.findUnique({ where: { key: "paystack_test_mode_enabled" } });
  return setting?.value === true ? "TEST" : "LIVE";
}
async function getUser(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, username: true, fullName: true, country: true, pricingCountry: true, status: true } });
  if (!user || user.status !== "ACTIVE") throw AppError.unauthorized("An active MAX Auth account is required.");
  const country = (user.country || user.pricingCountry || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) throw AppError.conflict("Set your country in MAX Auth before purchasing Max Code.", "COUNTRY_NOT_SET");
  return { user, country };
}
async function baseTier(userId: string, _username: string) {
  return (await resolveSubscriptionEntitlement(userId)).tier;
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
      prisma.maxCodeSubscription.findFirst({
        where: {
          userId,
          environment: "LIVE",
          OR: [
            { status: "PENDING", createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
            { status: { in: ["ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"] }, currentPeriodEnd: { gt: new Date() } }
          ]
        },
        orderBy: { createdAt: "desc" }
      })
    ]);
    const tier = await baseTier(user.id, user.username);
    const currency = country === "NG" ? "NGN" : "USD";
    return {
      country, currency, usage, maxOneIncluded: tier === "ONE",
      activeSubscription: active ? { purchaseSource: active.purchaseSource, status: active.status, currentPeriodEnd: active.currentPeriodEnd, cancelAtPeriodEnd: active.cancelAtPeriodEnd, checkoutUrl: active.checkoutUrl, provider: active.provider, amountMinor: active.amountMinor, currency: active.currency } : null,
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
    const active = await prisma.maxCodeSubscription.findFirst({ where: { userId, environment: "LIVE", status: { in: ["ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"] }, currentPeriodEnd: { gt: new Date() } } });
    if (active) throw AppError.conflict("A Max Code subscription is already active.", "MAX_CODE_ALREADY_ACTIVE");

    const provider = country === "NG" ? "PAYSTACK" : "AGENTAOS";
    const mode: Mode = provider === "PAYSTACK" ? await currentPaystackMode() : (process.env.AGENTAOS_MODE?.toUpperCase() === "TEST" ? "TEST" : "LIVE");
    const currency = provider === "PAYSTACK" ? "NGN" : "USDC";
    const amountMinor = provider === "PAYSTACK" ? (product === "STANDALONE" ? 500000 : 55000) : (product === "STANDALONE" ? 599 : 100);
    const pending = await prisma.maxCodeSubscription.findFirst({
      where: { userId, environment: mode, status: "PENDING", createdAt: { gte: new Date(Date.now() - 30 * 60 * 1000) } },
      orderBy: { createdAt: "desc" }
    });
    if (pending) {
      if (pending.purchaseSource === product && pending.checkoutUrl) {
        return { authorizationUrl: pending.checkoutUrl, provider: pending.provider, currency: pending.currency, amountMinor: pending.amountMinor, reference: pending.providerReference, resumed: true };
      }
      throw AppError.conflict("A Max Code checkout is already pending. Complete that payment or wait for the checkout session to expire before starting another.", "MAX_CODE_CHECKOUT_PENDING");
    }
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

      const linkId = agentOsLink(product, mode);
      if (!linkId) fail("The AgentaOS monthly subscription link for this Max Code product is not configured.", "MAX_CODE_PROVIDER_PLAN_NOT_CONFIGURED");
      const key = mode === "TEST" ? process.env.AGENTAOS_TEST_API_KEY : process.env.AGENTAOS_API_KEY;
      if (!key) throw AppError.conflict("AgentaOS credentials are not configured.", "AGENTAOS_NOT_CONFIGURED");
      const response = await fetch("https://api.agentaos.ai/api/v1/gateway/sessions", {
        method: "POST", headers: { "x-api-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({
          // The configured AgentaOS product owns the settlement currency (USDC).
          linkId, buyerEmail: user.email, buyerName: user.fullName || user.username,
          description: product === "STANDALONE" ? "Max Code monthly subscription" : "Max Code monthly add-on",
          successUrl: "https://myaccount.max-ai.name.ng/subscription?maxCode=processing",
          cancelUrl: "https://myaccount.max-ai.name.ng/subscription?maxCode=cancelled",
          webhookUrl: "https://auth.max-ai.name.ng/api/v1/subscriptions/agentaos/webhook",
          metadata: { product: "MAX_CODE", maxCodeSubscriptionId: record.id, customerId: userId, purchaseSource: product },
          expiresIn: 1800, idempotencyKey: randomUUID()
        }), signal: AbortSignal.timeout(15000)
      });
      const payload = await response.json().catch(() => ({})) as { session_id?: string; checkout_url?: string; message?: string };
      if (!response.ok || !payload.session_id || !payload.checkout_url) fail(payload.message || "AgentaOS returned an incomplete checkout response.", "AGENTAOS_INVALID_RESPONSE");
      await prisma.maxCodeSubscription.update({ where: { id: record.id }, data: { providerReference: payload.session_id, checkoutUrl: payload.checkout_url } });
      return { authorizationUrl: payload.checkout_url, provider, currency: "USDC", amountMinor, sessionId: payload.session_id };
    } catch (error) {
      await prisma.maxCodeSubscription.update({ where: { id: record.id }, data: { status: "FAILED" } }).catch(() => undefined);
      throw error;
    }
  },

  async cancel(userId: string, purchaseSource?: Product) {
    const sub = await prisma.maxCodeSubscription.findFirst({ where: { userId, environment: "LIVE", ...(purchaseSource ? { purchaseSource } : {}), status: { in: ["ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"] }, currentPeriodEnd: { gt: new Date() } }, orderBy: { createdAt: "desc" } });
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
    const code = data.subscription?.subscription_code || data.subscription_code;
    const reference = data.reference || data.transaction?.reference;

    if (event.event === "subscription.create") {
      const email = data.customer?.email || data.email;
      const user = typeof email === "string"
        ? await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true } })
        : null;
      if (user && typeof data.subscription_code === "string" && typeof data.plan?.plan_code === "string") {
        const linked = await prisma.maxCodeSubscription.findFirst({
          where: { provider: "PAYSTACK", environment: mode, providerSubscriptionCode: data.subscription_code }
        });
        if (linked) {
          if (linked.userId !== user.id) {
            fail("The Paystack Max Code subscription is linked to a different MAX account.", "MAX_CODE_SUBSCRIPTION_ACCOUNT_MISMATCH");
          }
          if (linked.providerPlanCode !== data.plan.plan_code) return;
          await prisma.maxCodeSubscription.update({
            where: { id: linked.id },
            data: {
              providerCustomerCode: data.customer?.customer_code || linked.providerCustomerCode,
              providerEmailToken: typeof data.email_token === "string" ? data.email_token : linked.providerEmailToken
            }
          });
        } else {
          const pending = await prisma.maxCodeSubscription.findFirst({
            where: {
              userId: user.id, provider: "PAYSTACK", environment: mode,
              providerPlanCode: data.plan.plan_code,
              status: { in: ["PENDING", "ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"] },
              providerSubscriptionCode: null,
              createdAt: { gte: new Date(Date.now() - 48 * 60 * 60 * 1000) }
            },
            orderBy: { createdAt: "desc" }
          });
          if (pending) await prisma.maxCodeSubscription.update({
            where: { id: pending.id },
            data: {
              providerSubscriptionCode: data.subscription_code,
              providerCustomerCode: data.customer?.customer_code || pending.providerCustomerCode,
              providerEmailToken: typeof data.email_token === "string" ? data.email_token : pending.providerEmailToken,
              ...(!pending.currentPeriodEnd && typeof data.next_payment_date === "string" ? { currentPeriodEnd: new Date(data.next_payment_date) } : {})
            }
          });
        }
      }
      return;
    }

    const isPaidEvent = event.event === "charge.success" || event.event === "invoice.update";
    if (isPaidEvent && typeof reference === "string") {
      const initial = await prisma.maxCodeSubscription.findFirst({
        where: { provider: "PAYSTACK", environment: mode, providerReference: reference, status: "PENDING" }
      });
      const key = mode === "TEST" ? env.PAYSTACK_TEST_SECRET_KEY : env.PAYSTACK_SECRET_KEY;
      if (!key) fail("Paystack credentials are not configured.", "PAYSTACK_NOT_CONFIGURED");

      if (initial) {
        const response = await fetch("https://api.paystack.co/transaction/verify/" + encodeURIComponent(reference), {
          headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(12000)
        });
        const payload = await response.json() as { status?: boolean; data?: any };
        const payment = payload.data;
        if (!response.ok || !payload.status || payment?.reference !== initial.providerReference ||
            payment.status !== "success" || payment.amount !== initial.amountMinor ||
            payment.currency !== initial.currency || payment.metadata?.maxCodeSubscriptionId !== initial.id ||
            payment.metadata?.userId !== initial.userId ||
            (payment.plan?.plan_code && payment.plan.plan_code !== initial.providerPlanCode)) {
          fail("The Max Code Paystack payment did not match its pending subscription.", "MAX_CODE_PAYMENT_VERIFICATION_FAILED");
        }
        const initialUser = await prisma.user.findUnique({ where: { id: initial.userId }, select: { email: true } });
        if (!initialUser || (payment.customer?.email && payment.customer.email.toLowerCase() !== initialUser.email.toLowerCase())) {
          fail("The Max Code Paystack payment customer did not match the MAX account.", "MAX_CODE_PAYMENT_VERIFICATION_FAILED");
        }
        const paidAt = payment.paid_at ? new Date(payment.paid_at) : new Date();
        const nextEnd = payment.subscription?.next_payment_date ? new Date(payment.subscription.next_payment_date) : new Date(paidAt);
        if (!payment.subscription?.next_payment_date) nextEnd.setUTCMonth(nextEnd.getUTCMonth() + 1);
        await prisma.$transaction(async (tx) => {
          const duplicate = await tx.maxCodePayment.findUnique({ where: { providerReference: reference } });
          if (duplicate) return;
          const updated = await tx.maxCodeSubscription.update({
            where: { id: initial.id },
            data: {
              status: initial.cancelAtPeriodEnd ? "CANCEL_AT_PERIOD_END" : "ACTIVE",
              currentPeriodStart: paidAt, currentPeriodEnd: nextEnd,
              ...(payment.subscription?.subscription_code ? { providerSubscriptionCode: payment.subscription.subscription_code } : {}),
              ...(payment.customer?.customer_code ? { providerCustomerCode: payment.customer.customer_code } : {})
            }
          });
          await tx.maxCodePayment.create({
            data: {
              maxCodeSubscriptionId: updated.id, providerReference: reference,
              amountMinor: payment.amount, currency: payment.currency, status: "SUCCESS",
              paidAt, periodStart: paidAt, periodEnd: nextEnd
            }
          });
        });
        return;
      }

      if (event.event === "invoice.update" && !(data.paid === true || data.paid === 1 || String(data.status).toLowerCase() === "success")) return;
      if (typeof code !== "string") return;
      const duplicate = await prisma.maxCodePayment.findUnique({ where: { providerReference: reference } });
      if (duplicate) return;
      const recurring = await prisma.maxCodeSubscription.findFirst({
        where: { provider: "PAYSTACK", environment: mode, providerSubscriptionCode: code }
      });
      if (!recurring) return;
      const [paymentResponse, subscriptionResponse] = await Promise.all([
        fetch("https://api.paystack.co/transaction/verify/" + encodeURIComponent(reference), {
          headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(12000)
        }),
        fetch("https://api.paystack.co/subscription/" + encodeURIComponent(code), {
          headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(12000)
        })
      ]);
      const paymentPayload = await paymentResponse.json() as { status?: boolean; data?: any };
      const subscriptionPayload = await subscriptionResponse.json() as { status?: boolean; data?: any };
      const payment = paymentPayload.data;
      const remote = subscriptionPayload.data;
      const recurringUser = await prisma.user.findUnique({ where: { id: recurring.userId }, select: { email: true, status: true } });
      if (!recurringUser || recurringUser.status !== "ACTIVE" ||
          (payment?.customer?.email && payment.customer.email.toLowerCase() !== recurringUser.email.toLowerCase())) {
        fail("The recurring Max Code payment customer did not match the MAX account.", "MAX_CODE_PAYMENT_ACCOUNT_MISMATCH");
      }
      if (!paymentResponse.ok || !paymentPayload.status || !subscriptionResponse.ok || !subscriptionPayload.status ||
          payment?.reference !== reference || payment.status !== "success" ||
          payment.amount !== recurring.amountMinor || payment.currency !== recurring.currency ||
          remote?.subscription_code !== code || remote.amount !== recurring.amountMinor ||
          remote.plan?.plan_code !== recurring.providerPlanCode ||
          (recurring.providerCustomerCode && remote.customer?.customer_code !== recurring.providerCustomerCode) ||
          (payment.customer?.customer_code && remote.customer?.customer_code && payment.customer.customer_code !== remote.customer.customer_code)) {
        fail("The recurring Max Code payment or Paystack subscription did not match the stored product.", "MAX_CODE_RENEWAL_VERIFICATION_FAILED");
      }
      const paidAt = payment.paid_at ? new Date(payment.paid_at) : new Date();
      const providerEnd = remote.next_payment_date ? new Date(remote.next_payment_date) : null;
      const invoiceEnd = typeof data.period_end === "string" ? new Date(data.period_end) : null;
      const periodEnd = providerEnd && providerEnd > paidAt ? providerEnd
        : invoiceEnd && invoiceEnd > paidAt ? invoiceEnd
        : new Date(Math.max(paidAt.getTime(), recurring.currentPeriodEnd?.getTime() || 0));
      if (!(providerEnd && providerEnd > paidAt) && !(invoiceEnd && invoiceEnd > paidAt)) periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);
      const periodStart = typeof data.period_start === "string" ? new Date(data.period_start) : recurring.currentPeriodEnd || paidAt;
      const remoteStatus = String(remote.status || "").toLowerCase();
      const cancelPending = recurring.cancelAtPeriodEnd || ["non-renewing", "cancelled", "completed"].includes(remoteStatus);
      const nextStatus = cancelPending ? (periodEnd > new Date() ? "CANCEL_AT_PERIOD_END" : "CANCELLED") : "ACTIVE";

      await prisma.$transaction(async (tx) => {
        const already = await tx.maxCodePayment.findUnique({ where: { providerReference: reference } });
        if (already) return;
        const latest = await tx.maxCodeSubscription.findUnique({ where: { id: recurring.id } });
        if (!latest) return;
        const newer = !latest.currentPeriodStart || paidAt >= latest.currentPeriodStart;
        await tx.maxCodePayment.create({
          data: {
            maxCodeSubscriptionId: latest.id, providerReference: reference,
            amountMinor: payment.amount, currency: payment.currency, status: "SUCCESS",
            paidAt, periodStart, periodEnd
          }
        });
        if (newer) await tx.maxCodeSubscription.update({
          where: { id: latest.id },
          data: {
            status: nextStatus, currentPeriodStart: paidAt, currentPeriodEnd: periodEnd,
            cancelAtPeriodEnd: cancelPending,
            ...(remote.customer?.customer_code ? { providerCustomerCode: remote.customer.customer_code } : {})
          }
        });
      });
      return;
    }

    if (typeof code === "string" && ["subscription.not_renew", "subscription.disable", "invoice.payment_failed"].includes(String(event.event))) {
      const sub = await prisma.maxCodeSubscription.findFirst({
        where: { provider: "PAYSTACK", environment: mode, providerSubscriptionCode: code }
      });
      if (!sub) return;
      const invoiceStart = typeof data.period_start === "string" ? new Date(data.period_start) : null;
      if (event.event === "invoice.payment_failed" && invoiceStart && sub.currentPeriodStart && invoiceStart <= sub.currentPeriodStart) return;
      const key = mode === "TEST" ? env.PAYSTACK_TEST_SECRET_KEY : env.PAYSTACK_SECRET_KEY;
      if (!key) throw AppError.conflict("Paystack credentials are not configured.", "PAYSTACK_NOT_CONFIGURED");
      const response = await fetch("https://api.paystack.co/subscription/" + encodeURIComponent(code), {
        headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(12000)
      });
      const payload = await response.json() as { status?: boolean; data?: { status?: string } };
      if (!response.ok || !payload.status) fail("Paystack subscription state could not be reconciled.", "MAX_CODE_SUBSCRIPTION_STATE_UNAVAILABLE");
      const remoteStatus = String(payload.data?.status || "").toLowerCase();
      const paidThrough = !!sub.currentPeriodEnd && sub.currentPeriodEnd > new Date();
      const nextStatus = remoteStatus === "active" ? "ACTIVE"
        : remoteStatus === "attention" ? (paidThrough ? "PAST_DUE" : "CANCELLED")
        : ["non-renewing", "cancelled", "completed"].includes(remoteStatus)
          ? (paidThrough ? "CANCEL_AT_PERIOD_END" : "CANCELLED") : null;
      if (nextStatus === null) throw AppError.conflict("Paystack returned an unrecognised Max Code subscription state.", "MAX_CODE_SUBSCRIPTION_STATE_UNAVAILABLE");
      await prisma.maxCodeSubscription.update({
        where: { id: sub.id },
        data: { status: nextStatus, cancelAtPeriodEnd: nextStatus === "CANCEL_AT_PERIOD_END" }
      });
    }
  },

  async handleAgentOsWebhook(event: { type?: string; data?: Record<string, any> }) {
    const data = event.data || {};
    const metadata = data.metadata && typeof data.metadata === "object" ? data.metadata : {};
    if (event.type === "checkout.session.completed") {
      const sessionId = data.session_id;
      const subId = metadata.maxCodeSubscriptionId;
      if (typeof sessionId !== "string" || typeof subId !== "string" || !["USD", "USDC"].includes(String(data.currency).toUpperCase())) return;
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
      const source: Product | null = data.link_id === (mode === "TEST" ? env.AGENTAOS_TEST_MAX_CODE_STANDALONE_LINK : env.AGENTAOS_MAX_CODE_STANDALONE_LINK) ? "STANDALONE"
        : data.link_id === (mode === "TEST" ? env.AGENTAOS_TEST_MAX_CODE_ADDON_LINK : env.AGENTAOS_MAX_CODE_ADDON_LINK) ? "ADDON" : null;
      if (user && source) {
        sub = await prisma.maxCodeSubscription.findFirst({ where: { userId: user.id, provider: "AGENTAOS", environment: mode, purchaseSource: source, status: { in: ["PENDING", "ACTIVE"] } }, orderBy: { createdAt: "desc" } });
        if (sub) sub = await prisma.maxCodeSubscription.update({ where: { id: sub.id }, data: { providerSubscriptionCode: subscriptionId, ...(typeof data.current_period_end === "string" ? { currentPeriodEnd: new Date(data.current_period_end) } : {}) } });
      }
    }
    if (!sub) return;
    if (event.type === "subscription.created") {
      const providerStatus = String(data.status || "active").toLowerCase();
      const end = typeof data.current_period_end === "string" ? new Date(data.current_period_end) : null;
      if (providerStatus === "active" || providerStatus === "trialing") {
        await activate(sub.id, subscriptionId, typeof data.customer_id === "string" ? data.customer_id : null, null, end);
      } else {
        await prisma.maxCodeSubscription.update({ where: { id: sub.id }, data: {
          providerSubscriptionCode: subscriptionId,
          ...(end ? { currentPeriodEnd: end } : {})
        } });
      }
      return;
    }
    if (event.type === "subscription.payment_failed") await prisma.maxCodeSubscription.update({ where: { id: sub.id }, data: { status: "PAST_DUE" } });
    if (event.type === "subscription.canceled") await prisma.maxCodeSubscription.update({ where: { id: sub.id }, data: { status: "CANCELLED", cancelAtPeriodEnd: false } });
    if (event.type === "subscription.renewed" || event.type === "subscription.updated") {
      const providerStatus = String(data.status || "").toLowerCase();
      const status = providerStatus === "past_due" || providerStatus === "unpaid" ? "PAST_DUE"
        : providerStatus === "canceled" || providerStatus === "cancelled" ? "CANCELLED"
        : providerStatus === "active" || providerStatus === "trialing" ? "ACTIVE" : sub.status;
      const end = typeof data.current_period_end === "string" ? new Date(data.current_period_end) : null;
      await prisma.maxCodeSubscription.update({ where: { id: sub.id }, data: {
        status, currentPeriodStart: event.type === "subscription.renewed" ? new Date() : sub.currentPeriodStart,
        ...(end ? { currentPeriodEnd: end } : {}),
        cancelAtPeriodEnd: data.cancel_at_period_end === true || status === "CANCELLED"
      } });
    }
  }
};
