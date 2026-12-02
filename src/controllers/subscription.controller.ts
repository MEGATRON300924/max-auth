import { Request, Response, NextFunction } from "express";
import { prisma } from "../database/prisma";
import { ok } from "../utils/response";
import { MAX_PLAN_CATALOG } from "../config/planCatalog";
import { paystackService, identifyPaystackWebhookEnvironment } from "../services/paystack.service";

export const subscriptionController = {
  async plans(_req: Request, res: Response) {
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=60");
    return ok(res, { plans: Object.values(MAX_PLAN_CATALOG) });
  },


  async checkout(req: Request, res: Response, next: NextFunction) {
    try {
      const { planCode, currency = "NGN", provider = "PAYSTACK" } = req.body ?? {};
      if (provider !== "PAYSTACK" || currency !== "NGN" || typeof planCode !== "string") {
        return res.status(400).json({ success: false, error: { code: "INVALID_CHECKOUT_REQUEST", message: "Choose a supported MAX plan and pay in NGN with Paystack." } });
      }
      const checkout = await paystackService.initializeCheckout(req.user!.sub, planCode);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, checkout, 201);
    } catch (error) { return next(error); }
  },

  async callback(req: Request, res: Response, next: NextFunction) {
    try {
      const reference = typeof req.query.reference === "string" ? req.query.reference : "";
      await paystackService.verifyAndActivate(reference);
      const payment = await prisma.billingPayment.findUnique({
        where: { providerReference: reference },
        select: { userId: true, tier: true, status: true },
      });
      if (!payment || payment.status !== "SUCCESS") {
        throw new Error("Verified payment record was not marked successful.");
      }
      const confirmationPath: Record<string, string> = {
        STUDENT: "max-student-confirmed",
        PLUS: "max-plus-confirmed",
        PRO: "max-pro-confirmed",
        ULTRA: "max-ultra-confirmed",
        ONE: "max-one-confirmed",
      };
      const slug = confirmationPath[payment.tier];
      if (!slug) throw new Error("Unsupported MAX plan confirmation.");
      return res.redirect(303,
        `https://auth.max-ai.name.ng/${slug}/${encodeURIComponent(payment.userId)}/${encodeURIComponent(reference)}`
      );
    } catch (error) {
      // The webhook remains the primary activation signal; the callback is a
      // server-side verification fallback and never trusts a browser status flag.
      return res.redirect(303, "https://api.max-ai.name.ng/subscription?payment=pending");
    }
  },

  async confirmation(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.params.userId;
      const sessionId = req.params.sessionId;
      if (!userId || !sessionId || req.user!.sub !== userId) {
        return res.status(404).json({ success: false, error: { code: "CONFIRMATION_NOT_FOUND", message: "This payment confirmation is not available for this account." } });
      }
      const payment = await prisma.billingPayment.findFirst({
        where: { providerReference: sessionId, userId, status: "SUCCESS" },
        select: { tier: true, environment: true, paidAt: true, currency: true, amountMinor: true },
      });
      if (!payment) {
        return res.status(404).json({ success: false, error: { code: "CONFIRMATION_NOT_FOUND", message: "A successful payment for this MAX account could not be verified." } });
      }
      const plan = MAX_PLAN_CATALOG[payment.tier as keyof typeof MAX_PLAN_CATALOG];
      if (!plan || payment.tier === "FREE") {
        return res.status(404).json({ success: false, error: { code: "CONFIRMATION_NOT_FOUND", message: "The MAX plan confirmation could not be found." } });
      }
      res.setHeader("Cache-Control", "no-store");
      return ok(res, {
        plan: { code: plan.code, name: plan.name, features: plan.features },
        environment: payment.environment,
        paidAt: payment.paidAt,
        currency: payment.currency,
        amountMinor: payment.amountMinor,
      });
    } catch (error) { return next(error); }
  },

  async paystackWebhook(req: Request, res: Response, next: NextFunction) {
    try {
      const environment = identifyPaystackWebhookEnvironment(req.rawBody, {
        paystackSignature: req.get("paystack-signature") || undefined,
        legacySignature: req.get("x-paystack-signature") || undefined,
      });
      if (!environment) return res.status(401).json({ success: false, error: { code: "INVALID_PAYSTACK_SIGNATURE", message: "Webhook signature verification failed." } });
      await paystackService.handleWebhook(req.body, environment);
      return res.sendStatus(200);
    } catch (error) { return next(error); }
  },

  async me(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.user!.sub;
      const [user, subscription] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId }, select: { username: true, subscriptionTier: true } }),
        prisma.subscription.findFirst({
          where: { userId, environment: "LIVE" },
          orderBy: { createdAt: "desc" },
          select: {
            tier: true, billingInterval: true, status: true, provider: true,
            currentPeriodStart: true, currentPeriodEnd: true, cancelAtPeriodEnd: true
          }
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
        : subscription?.provider === "PAYSTACK"
          ? subscriptionIsEntitled
            ? subscription.tier
            : user.subscriptionTier === subscription.tier ? "FREE" : user.subscriptionTier
          : subscriptionIsEntitled ? subscription!.tier : user.subscriptionTier;
      const plan = MAX_PLAN_CATALOG[tier as keyof typeof MAX_PLAN_CATALOG] ?? MAX_PLAN_CATALOG.FREE;
      res.setHeader("Cache-Control", "no-store");
      return ok(res, {
        tier,
        plan,
        subscription: subscription ? {
          billingInterval: subscription.billingInterval,
          status: subscription.status,
          provider: subscription.provider,
          currentPeriodStart: subscription.currentPeriodStart,
          currentPeriodEnd: subscription.currentPeriodEnd,
          cancelAtPeriodEnd: subscription.cancelAtPeriodEnd
        } : null
      });
    } catch (error) { next(error); }
  }
};
