import { Request, Response, NextFunction } from "express";
import { prisma } from "../database/prisma";
import { ok } from "../utils/response";
import { MAX_PLAN_CATALOG } from "../config/planCatalog";

export const subscriptionController = {
  async plans(_req: Request, res: Response) {
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=60");
    return ok(res, { plans: Object.values(MAX_PLAN_CATALOG) });
  },

  async me(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = req.user!.sub;
      const [user, subscription] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId }, select: { username: true, subscriptionTier: true } }),
        prisma.subscription.findFirst({
          where: { userId, status: { in: ["ACTIVE", "PAST_DUE", "CANCEL_AT_PERIOD_END"] } },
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
      const tier = user.username.toLowerCase() === "zionopaaje"
        ? "ONE"
        : subscription?.status === "ACTIVE" || subscription?.status === "CANCEL_AT_PERIOD_END"
          ? subscription.tier : user.subscriptionTier;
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
