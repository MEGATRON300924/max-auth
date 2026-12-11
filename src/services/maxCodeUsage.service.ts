import { prisma } from "../database/prisma";
import { env } from "../config/env";
import { AppError } from "../utils/AppError";
import { resolveSubscriptionEntitlement } from "./subscriptionEntitlement.service";

type Source = "MAX_ONE_INCLUDED" | "STANDALONE" | "ADDON";
type Entitlement =
  | { enabled: true; source: Source; allowance: number; periodStart: Date; periodEnd: Date }
  | { enabled: false; source: null; allowance: 0; periodStart: Date; periodEnd: Date };
const eligibleAddonTiers = new Set(["STUDENT", "PLUS", "PRO", "ULTRA"]);

function monthlyWindow(start?: Date | null, end?: Date | null) {
  const now = new Date();
  if (start && end && start <= now && end > now) return { periodStart: start, periodEnd: end };
  const periodStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const periodEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { periodStart, periodEnd };
}

async function resolveEntitlement(userId: string): Promise<Entitlement> {
  const now = new Date();
  const [base, codeSubscription] = await Promise.all([
    resolveSubscriptionEntitlement(userId, now),
    prisma.maxCodeSubscription.findFirst({
      where: {
        userId,
        environment: "LIVE",
        status: { in: ["ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"] },
        currentPeriodEnd: { gt: now }
      },
      orderBy: [{ currentPeriodStart: "desc" }, { createdAt: "desc" }]
    })
  ]);

  const baseTier = base.tier;
  if (baseTier === "ONE") {
    const window = monthlyWindow();
    return { enabled: true, source: "MAX_ONE_INCLUDED", allowance: env.MAX_CODE_MAX_ONE_MONTHLY_ALLOWANCE, ...window };
  }

  if (codeSubscription?.purchaseSource === "STANDALONE") {
    const window = monthlyWindow(codeSubscription.currentPeriodStart, codeSubscription.currentPeriodEnd);
    return { enabled: true, source: "STANDALONE", allowance: env.MAX_CODE_STANDALONE_MONTHLY_ALLOWANCE, ...window };
  }

  const addonBaseEligible = eligibleAddonTiers.has(String(baseTier)) &&
    (base.isPaidSubscription || base.source === "ADMIN_GRANT");
  if (codeSubscription?.purchaseSource === "ADDON" && addonBaseEligible) {
    const window = monthlyWindow(codeSubscription.currentPeriodStart, codeSubscription.currentPeriodEnd);
    return { enabled: true, source: "ADDON", allowance: env.MAX_CODE_ADDON_MONTHLY_ALLOWANCE, ...window };
  }

  return { enabled: false, source: null, allowance: 0, ...monthlyWindow() };
}

async function ensurePeriod(userId: string, entitlement: Extract<Entitlement, { enabled: true }>) {
  return prisma.maxCodeUsagePeriod.upsert({
    where: { userId_periodStart: { userId, periodStart: entitlement.periodStart } },
    create: {
      userId,
      periodStart: entitlement.periodStart,
      periodEnd: entitlement.periodEnd,
      purchaseSource: entitlement.source,
      allowance: entitlement.allowance
    },
    update: {
      periodEnd: entitlement.periodEnd,
      purchaseSource: entitlement.source,
      allowance: entitlement.allowance
    }
  });
}

export const maxCodeUsageService = {
  async summary(userId: string) {
    const entitlement = await resolveEntitlement(userId);
    if (!entitlement.enabled) return { enabled: false, source: null, allowance: 0, used: 0, remaining: 0, periodStart: entitlement.periodStart, periodEnd: entitlement.periodEnd };
    const period = await ensurePeriod(userId, entitlement);
    return {
      enabled: true,
      source: entitlement.source,
      allowance: period.allowance,
      used: period.usedRequests,
      remaining: Math.max(0, period.allowance - period.usedRequests),
      periodStart: period.periodStart,
      periodEnd: period.periodEnd
    };
  },

  async consume(userId: string, idempotencyKey: string) {
    if (!/^[A-Za-z0-9._:-]{8,160}$/.test(idempotencyKey)) throw AppError.badRequest("A valid idempotency key is required.", "INVALID_IDEMPOTENCY_KEY");
    const existingEvent = await prisma.maxCodeUsageEvent.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
    if (existingEvent) return { consumed: existingEvent.status === "CONSUMED", alreadyProcessed: true, status: existingEvent.status };
    const entitlement = await resolveEntitlement(userId);
    if (!entitlement.enabled) throw AppError.forbidden("Max Code is not active on this account.", "MAX_CODE_NOT_ENTITLED");
    const period = await ensurePeriod(userId, entitlement);
    try {
      return await prisma.$transaction(async (tx) => {
        const event = await tx.maxCodeUsageEvent.create({ data: { userId, periodId: period.id, idempotencyKey, status: "CONSUMED" } });
        const updated = await tx.maxCodeUsagePeriod.updateMany({
          where: { id: period.id, usedRequests: { lt: period.allowance } },
          data: { usedRequests: { increment: 1 } }
        });
        if (updated.count !== 1) throw AppError.tooMany("Your monthly Max Code request allowance has been used up.", "MAX_CODE_MONTHLY_LIMIT_REACHED");
        return { consumed: true, alreadyProcessed: false, status: event.status, used: period.usedRequests + 1, remaining: Math.max(0, period.allowance - period.usedRequests - 1) };
      });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && (error as {code?:string}).code === "P2002") {
        const event = await prisma.maxCodeUsageEvent.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
        return { consumed: event?.status === "CONSUMED", alreadyProcessed: true, status: event?.status ?? "UNKNOWN" };
      }
      throw error;
    }
  },

  async releaseForSystemError(userId: string, idempotencyKey: string) {
    return prisma.$transaction(async (tx) => {
      const event = await tx.maxCodeUsageEvent.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
      if (!event || event.status !== "CONSUMED") return { released: false, reason: "NOT_CONSUMED" };
      const marked = await tx.maxCodeUsageEvent.updateMany({ where: { id: event.id, status: "CONSUMED" }, data: { status: "REFUNDED_SYSTEM_ERROR" } });
      if (marked.count !== 1) return { released: false, reason: "ALREADY_SETTLED" };
      await tx.maxCodeUsagePeriod.update({ where: { id: event.periodId }, data: { usedRequests: { decrement: 1 } } });
      return { released: true };
    });
  }
};
