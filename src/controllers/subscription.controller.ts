import { Request, Response, NextFunction } from "express";
import { prisma } from "../database/prisma";
import { ok } from "../utils/response";
import { MAX_PLAN_CATALOG } from "../config/planCatalog";
import { paystackService, identifyPaystackWebhookEnvironment } from "../services/paystack.service";
import { agentOsService, verifyAgentOsWebhook } from "../services/agentos.service";
import { logger } from "../utils/logger";
import { maxCodeBillingService } from "../services/maxCodeBilling.service";

export const subscriptionController = {
  async plans(req: Request, res: Response) {
    const country = req.user
      ? (await prisma.user.findUnique({ where: { id: req.user.sub }, select: { country: true } }))?.country?.toUpperCase() ?? null
      : null;
    const currency = country === "NG" ? "NGN" : "USD";
    const provider = country === "NG" ? "PAYSTACK" : "AGENTAOS";
    const plans = Object.values(MAX_PLAN_CATALOG).map((plan) => ({
      ...plan,
      monthly: { [currency]: plan.monthly[currency] },
    }));
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { country, currency, provider, plans });
  },


  async checkout(req: Request, res: Response, next: NextFunction) {
    try {
      const { planCode } = req.body ?? {};
      if (typeof planCode !== "string" || !Object.prototype.hasOwnProperty.call(MAX_PLAN_CATALOG, planCode) || planCode === "FREE") {
        return res.status(400).json({ success: false, error: { code: "INVALID_CHECKOUT_REQUEST", message: "Choose a supported MAX paid plan." } });
      }
      const account = await prisma.user.findUnique({
        where: { id: req.user!.sub },
        select: { country: true },
      });
      const country = account?.country?.trim().toUpperCase();
      if (!country || !/^[A-Z]{2}$/.test(country)) {
        return res.status(409).json({ success: false, error: { code: "COUNTRY_NOT_SET", message: "Set your country in your MAX Account before choosing a subscription." } });
      }
      const checkout = country === "NG"
        ? await paystackService.initializeCheckout(req.user!.sub, planCode)
        : await agentOsService.initializeCheckout(req.user!.sub, planCode);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { ...checkout, country, provider: country === "NG" ? "PAYSTACK" : "AGENTAOS", currency: country === "NG" ? "NGN" : "USD" }, 201);
    } catch (error) { return next(error); }
  },

  async callback(req: Request, res: Response) {
    const reference = typeof req.query.reference === "string" ? req.query.reference : "";
    let billingEnvironment: "LIVE" | "TEST" | "UNKNOWN" = "UNKNOWN";
    try {
      if (!reference) {
        logger.warn("Paystack returned to MAX Auth without a transaction reference", {
          requestId: req.requestId,
        });
        return res.redirect(303, "https://api.max-ai.name.ng/subscription?payment=error");
      }

      const maxCodePayment = await prisma.maxCodeSubscription.findUnique({
        where: { providerReference: reference },
        select: { status: true },
      });
      if (maxCodePayment) {
        const result = maxCodePayment.status === "ACTIVE" || maxCodePayment.status === "CANCEL_AT_PERIOD_END" ? "success" : "processing";
        return res.redirect(303, "https://api.max-ai.name.ng/subscription?maxCode=" + result);
      }
      const payment = await prisma.billingPayment.findUnique({
        where: { providerReference: reference },
        select: { environment: true },
      });
      billingEnvironment = payment?.environment === "TEST" ? "TEST" : payment?.environment === "LIVE" ? "LIVE" : "UNKNOWN";
      await paystackService.verifyAndActivate(reference);
      const environment = billingEnvironment === "TEST" ? "&environment=test" : "";
      return res.redirect(303, `https://api.max-ai.name.ng/subscription?payment=success${environment}`);
    } catch (error) {
      // Never trust a browser-supplied status. Verify against Paystack using the
      // environment stored with the original payment, and log safe diagnostics.
      const candidate = error as { code?: unknown; message?: unknown; statusCode?: unknown };
      const errorCode = typeof candidate?.code === "string" ? candidate.code : "UNKNOWN_ERROR";
      const errorMessage = typeof candidate?.message === "string" ? candidate.message : "Unknown callback verification error";
      logger.warn("Paystack callback verification failed", {
        reference,
        environment: billingEnvironment,
        errorCode,
        errorMessage,
        statusCode: typeof candidate?.statusCode === "number" ? candidate.statusCode : undefined,
        requestId: req.requestId,
      });

      // A confirmed non-success or a mismatch is a failed payment. Temporary
      // provider/configuration errors stay pending so a valid webhook can still
      // complete the transaction independently.
      const failedCodes = new Set([
        "PAYMENT_VERIFICATION_FAILED",
        "PAYMENT_ACCOUNT_MISMATCH",
        "PAYMENT_PLAN_MISMATCH",
        "PAYMENT_NOT_FOUND",
      ]);
      const result = failedCodes.has(errorCode) ? "failed" : "pending";
      return res.redirect(303, `https://api.max-ai.name.ng/subscription?payment=${result}`);
    }
  },

  async paystackWebhook(req: Request, res: Response, next: NextFunction) {
    try {
      const environment = identifyPaystackWebhookEnvironment(req.rawBody, {
        paystackSignature: req.get("paystack-signature") || undefined,
        legacySignature: req.get("x-paystack-signature") || undefined,
      });
      if (!environment) return res.status(401).json({ success: false, error: { code: "INVALID_PAYSTACK_SIGNATURE", message: "Webhook signature verification failed." } });
      const webhookEvent = req.body?.event;
      const webhookData = req.body?.data || {};
      const webhookReference = webhookData.reference;
      const webhookSubscriptionCode = webhookData.subscription?.subscription_code || webhookData.subscription_code;
      const isMaxCodeCharge = webhookEvent === "charge.success"
        ? !!(await prisma.maxCodeSubscription.findFirst({
            where: {
              provider: "PAYSTACK", environment,
              OR: [
                ...(typeof webhookReference === "string" ? [{ providerReference: webhookReference }] : []),
                ...(typeof webhookSubscriptionCode === "string" ? [{ providerSubscriptionCode: webhookSubscriptionCode }] : [])
              ]
            }
          }))
        : false;
      if (!isMaxCodeCharge) await paystackService.handleWebhook(req.body, environment);
      await maxCodeBillingService.handlePaystackWebhook(req.body, environment);
      const baseSubscriptionCode = req.body?.data?.subscription?.subscription_code || req.body?.data?.subscription_code;
      if (environment === "LIVE" && ["subscription.not_renew", "subscription.disable"].includes(String(webhookEvent)) && typeof baseSubscriptionCode === "string") {
        const base = await prisma.subscription.findFirst({ where: { provider: "PAYSTACK", environment: "LIVE", providerSubscriptionCode: baseSubscriptionCode }, select: { userId: true } });
        if (base) {
          const addon = await prisma.maxCodeSubscription.findFirst({ where: { userId: base.userId, purchaseSource: "ADDON", environment: "LIVE", status: { in: ["ACTIVE", "PAST_DUE"] } }, select: { id: true } });
          if (addon) await maxCodeBillingService.cancel(base.userId, "ADDON");
        }
      }
      return res.sendStatus(200);
    } catch (error) { return next(error); }
  },

  async agentOsWebhook(req: Request, res: Response, next: NextFunction) {
    try {
      if (!verifyAgentOsWebhook(req.rawBody, req.get("x-agentaos-signature") || undefined)) {
        return res.status(401).json({ success: false, error: { code: "INVALID_AGENTAOS_SIGNATURE", message: "Webhook signature verification failed." } });
      }
      await agentOsService.handleWebhook(req.body);
      await maxCodeBillingService.handleAgentOsWebhook(req.body);
      const agentData = req.body?.data || {};
      const agentEvent = req.body?.type;
      if (agentData.livemode === true && ["subscription.canceled", "subscription.updated"].includes(String(agentEvent)) && (agentEvent === "subscription.canceled" || agentData.cancel_at_period_end === true) && typeof agentData.id === "string") {
        const base = await prisma.subscription.findFirst({ where: { provider: "AGENTAOS", environment: "LIVE", providerSubscriptionCode: agentData.id }, select: { userId: true } });
        if (base) {
          const addon = await prisma.maxCodeSubscription.findFirst({ where: { userId: base.userId, purchaseSource: "ADDON", environment: "LIVE", status: { in: ["ACTIVE", "PAST_DUE"] } }, select: { id: true } });
          if (addon) await maxCodeBillingService.cancel(base.userId, "ADDON");
        }
      }
      return res.sendStatus(200);
    } catch (error) { return next(error); }
  },

  async cancel(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.user!.sub;
      const subscription = await prisma.subscription.findFirst({
        where: { userId, environment: "LIVE", status: { in: ["ACTIVE", "PAST_DUE", "CANCEL_AT_PERIOD_END"] } },
        orderBy: { createdAt: "desc" },
        select: { provider: true },
      });
      if (!subscription) return res.status(404).json({ success: false, error: { code: "SUBSCRIPTION_NOT_FOUND", message: "There is no active paid subscription to cancel." } });
      const result = subscription.provider === "PAYSTACK"
        ? await paystackService.cancelSubscription(userId)
        : subscription.provider === "AGENTAOS"
          ? await agentOsService.cancelSubscription(userId)
          : null;
      if (!result) return res.status(409).json({ success: false, error: { code: "UNSUPPORTED_BILLING_PROVIDER", message: "This subscription cannot be cancelled through MAX Auth." } });
      const addon = await prisma.maxCodeSubscription.findFirst({
        where: { userId, purchaseSource: "ADDON", environment: "LIVE", status: { in: ["ACTIVE", "PAST_DUE", "CANCEL_AT_PERIOD_END"] } },
        orderBy: { createdAt: "desc" },
        select: { id: true }
      });
      const maxCodeAddon = addon ? await maxCodeBillingService.cancel(userId, "ADDON") : null;
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { ...result, maxCodeAddon });
    } catch (error) { return next(error); }
  },

  async me(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.user!.sub;
      const now = new Date();
      const [user, subscription, adminGrant] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId }, select: { username: true, subscriptionTier: true, isAdmin: true } }),
        prisma.subscription.findFirst({
          where: { userId, environment: "LIVE" },
          orderBy: { createdAt: "desc" },
          select: {
            id: true, tier: true, billingInterval: true, status: true, provider: true,
            currentPeriodStart: true, currentPeriodEnd: true, cancelAtPeriodEnd: true
          }
        }),
        prisma.adminPlanGrant.findFirst({
          where: { userId, revokedAt: null, startsAt: { lte: now }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
          orderBy: { createdAt: "desc" },
          select: { id: true, tier: true, reason: true, startsAt: true, expiresAt: true }
        })
      ]);
      if (!user) return res.status(404).json({ success: false, error: { code: "USER_NOT_FOUND", message: "MAX Auth account not found." } });
      // The primary MAX ecosystem owner has a permanent MAX One entitlement.
      // This owner override intentionally takes precedence over any billing record.
      const subscriptionPeriodIsValid = !!subscription?.currentPeriodEnd && subscription.currentPeriodEnd > new Date();
      const subscriptionIsEntitled = subscription?.status === "ACTIVE" ||
        subscription?.status === "CANCEL_AT_PERIOD_END" ||
        (subscription?.status === "PAST_DUE" && subscriptionPeriodIsValid);
      const tier = user.username.toLowerCase() === "zionopaaje"
        ? "ONE"
        : adminGrant
          ? adminGrant.tier
          : user.isAdmin
            ? "ONE"
            : subscriptionIsEntitled
            ? subscription!.tier
            : subscription && user.subscriptionTier === subscription.tier
              ? "FREE"
              : user.subscriptionTier;
      const plan = MAX_PLAN_CATALOG[tier as keyof typeof MAX_PLAN_CATALOG] ?? MAX_PLAN_CATALOG.FREE;
      res.setHeader("Cache-Control", "no-store");
      return ok(res, {
        tier,
        plan,
        subscription: subscription ? {
          id: subscription.id,
          billingInterval: subscription.billingInterval,
          status: subscription.status,
          provider: subscription.provider,
          currentPeriodStart: subscription.currentPeriodStart,
          currentPeriodEnd: subscription.currentPeriodEnd,
          cancelAtPeriodEnd: subscription.cancelAtPeriodEnd
        } : null,
        adminGrant: adminGrant ? {
          id: adminGrant.id, tier: adminGrant.tier, reason: adminGrant.reason,
          startsAt: adminGrant.startsAt, expiresAt: adminGrant.expiresAt,
          source: "ADMIN"
        } : null
      });
    } catch (error) { next(error); }
  }
};
