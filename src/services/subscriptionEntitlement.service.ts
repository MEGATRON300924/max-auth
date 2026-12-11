import { prisma } from "../database/prisma";
import { MAX_PLAN_CATALOG } from "../config/planCatalog";
import { AppError } from "../utils/AppError";

const entitledStatuses = ["ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"] as const;

export async function resolveSubscriptionEntitlement(userId: string, now = new Date()) {
  const [user, subscriptions, adminGrant] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true, status: true }
    }),
    prisma.subscription.findMany({
      where: {
        userId,
        environment: "LIVE",
        status: { in: [...entitledStatuses] },
        currentPeriodEnd: { gt: now }
      },
      orderBy: [{ currentPeriodStart: "desc" }, { createdAt: "desc" }]
    }),
    prisma.adminPlanGrant.findFirst({
      where: {
        userId,
        revokedAt: null,
        startsAt: { lte: now },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
      },
      orderBy: [{ startsAt: "desc" }, { createdAt: "desc" }]
    })
  ]);

  if (!user || user.status !== "ACTIVE") {
    throw AppError.notFound("Active MAX Auth account not found.", "ACTIVE_USER_NOT_FOUND");
  }

  const subscription = subscriptions[0] ?? null;
  const ownerOverride = user.username.toLowerCase() === "zionopaaje";
  const tier = ownerOverride ? "ONE" : adminGrant?.tier ?? subscription?.tier ?? "FREE";
  const source = ownerOverride ? "OWNER" : adminGrant ? "ADMIN_GRANT" : subscription ? "SUBSCRIPTION" : "FREE";
  const plan = MAX_PLAN_CATALOG[tier as keyof typeof MAX_PLAN_CATALOG] ?? MAX_PLAN_CATALOG.FREE;

  return {
    userId,
    tier,
    source,
    plan,
    subscription,
    adminGrant,
    isOwnerOverride: ownerOverride,
    isPaidSubscription: !!subscription,
    periodEnd: subscription?.currentPeriodEnd ?? null
  };
}

export function subscriptionHasPaidAccess(subscription: {
  status: string;
  currentPeriodEnd: Date | null;
}, now = new Date()) {
  return entitledStatuses.includes(subscription.status as typeof entitledStatuses[number]) &&
    !!subscription.currentPeriodEnd &&
    subscription.currentPeriodEnd > now;
}
