import { Router } from "express";
import { z } from "zod";
import { authenticate } from "../middleware/authenticate";
import { prisma } from "../database/prisma";
import { AppError } from "../utils/AppError";
import { ok } from "../utils/response";
import { MAX_PLAN_CATALOG } from "../config/planCatalog";

const router = Router();
const memberSchema = z.object({ memberUserId: z.string().uuid() }).strict();
const SHARE_LIMIT = 4;
const activeStatuses = ["ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"];

async function getOwnerSubscription(ownerUserId: string) {
  const subscription = await prisma.subscription.findFirst({
    where: { userId: ownerUserId, environment: "LIVE", status: { in: activeStatuses } },
    orderBy: { createdAt: "desc" },
    select: { tier: true, status: true, currentPeriodEnd: true }
  });
  if (!subscription) return null;
  if (subscription.status === "PAST_DUE" && (!subscription.currentPeriodEnd || subscription.currentPeriodEnd <= new Date())) return null;
  if (subscription.currentPeriodEnd && subscription.currentPeriodEnd <= new Date()) return null;
  return subscription;
}

router.use(authenticate);
router.get("/", async (req, res, next) => {
  try {
    const ownerUserId = req.user!.sub;
    const subscription = await getOwnerSubscription(ownerUserId);
    const shares = await prisma.maxHomeFamilyShare.findMany({
      where: { ownerUserId, status: "ACTIVE" },
      orderBy: { grantedAt: "asc" },
      include: { member: { select: { id: true, username: true, displayName: true, email: true } } }
    });
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { eligible: !!subscription, ownerPlan: subscription?.tier ?? null, limit: SHARE_LIMIT, used: shares.length, available: Math.max(0, SHARE_LIMIT - shares.length), shares });
  } catch (error) { next(error); }
});

router.post("/", async (req, res, next) => {
  try {
    const parsed = memberSchema.safeParse(req.body);
    if (!parsed.success) throw AppError.badRequest("Choose a valid MAX account to share MAX Home with.", "INVALID_FAMILY_MEMBER");
    const ownerUserId = req.user!.sub;
    const memberUserId = parsed.data.memberUserId;
    if (ownerUserId === memberUserId) throw AppError.badRequest("You cannot share your plan with yourself.", "CANNOT_SHARE_WITH_SELF");
    const subscription = await getOwnerSubscription(ownerUserId);
    if (!subscription || subscription.tier === "FREE") throw AppError.forbidden("An active paid MAX subscription is required to share MAX Home.", "FAMILY_SHARING_NOT_ELIGIBLE");
    const member = await prisma.user.findUnique({ where: { id: memberUserId }, select: { id: true, status: true } });
    if (!member || member.status !== "ACTIVE") throw AppError.notFound("That MAX account could not be found or is not active.", "FAMILY_MEMBER_NOT_FOUND");
    const existing = await prisma.maxHomeFamilyShare.findUnique({ where: { memberUserId } });
    if (existing?.status === "ACTIVE" && existing.ownerUserId !== ownerUserId) throw AppError.conflict("This account already receives MAX Home sharing from another family head.", "FAMILY_MEMBER_ALREADY_SHARED");
    const count = await prisma.maxHomeFamilyShare.count({ where: { ownerUserId, status: "ACTIVE" } });
    if ((!existing || existing.status !== "ACTIVE") && count >= SHARE_LIMIT) throw AppError.conflict("You have reached the extended-family sharing limit for this subscription.", "FAMILY_SHARE_LIMIT_REACHED");
    const share = existing
      ? await prisma.maxHomeFamilyShare.update({ where: { id: existing.id }, data: { ownerUserId, status: "ACTIVE", grantedAt: new Date(), revokedAt: null } })
      : await prisma.maxHomeFamilyShare.create({ data: { ownerUserId, memberUserId } });
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { shared: true, share }, 201);
  } catch (error) { next(error); }
});

router.delete("/:memberUserId", async (req, res, next) => {
  try {
    const memberUserId = z.string().uuid().safeParse(req.params.memberUserId);
    if (!memberUserId.success) throw AppError.badRequest("A valid family member account is required.", "INVALID_FAMILY_MEMBER");
    const ownerUserId = req.user!.sub;
    const result = await prisma.maxHomeFamilyShare.updateMany({
      where: { ownerUserId, memberUserId: memberUserId.data, status: "ACTIVE" },
      data: { status: "REVOKED", revokedAt: new Date() }
    });
    if (!result.count) throw AppError.notFound("That account is not currently receiving your MAX Home sharing.", "FAMILY_SHARE_NOT_FOUND");
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { revoked: true, memberUserId: memberUserId.data });
  } catch (error) { next(error); }
});

router.get("/me", async (req, res, next) => {
  try {
    const share = await prisma.maxHomeFamilyShare.findUnique({
      where: { memberUserId: req.user!.sub },
      include: { owner: { select: { username: true } } }
    });
    const ownerSubscription = share?.status === "ACTIVE" ? await getOwnerSubscription(share.ownerUserId) : null;
    const entitled = !!ownerSubscription;
    if (share?.status === "ACTIVE" && !entitled) {
      await prisma.maxHomeFamilyShare.updateMany({ where: { id: share.id, status: "ACTIVE" }, data: { status: "SUSPENDED" } });
    }
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { shared: entitled, status: entitled ? "ACTIVE" : share?.status ?? "NONE", ownerUsername: entitled ? share?.owner.username ?? null : null, ownerPlan: entitled ? ownerSubscription?.tier ?? null : null, benefits: entitled ? ["MAX_HOME_PREMIUM"] : [] });
  } catch (error) { next(error); }
});

export default router;
