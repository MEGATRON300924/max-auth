import { Request, Response, NextFunction } from "express";
import { prisma } from "../database/prisma";
import { AppError } from "../utils/AppError";
import { ok } from "../utils/response";
import { mailService } from "../services/mail.service";
import { auditService } from "../services/audit.service";
import { env } from "../config/env";
import { MAX_PLAN_CATALOG } from "../config/planCatalog";
import type { AdminPermission } from "../middleware/requireAdminPermission";
import { createHash, randomBytes } from "crypto";
import { getPrimaryOwnerUserId } from "../security/primaryOwner";

const PERMISSIONS: AdminPermission[] = [
  "user_management", "admin_management", "organisation_review", "beta_management",
  "system_diagnostics", "broadcast_management", "security_management",
];
const safeAdmin = (record: any) => ({
  userId: record.user.id, username: record.user.username,
  fullName: record.user.fullName, displayName: record.user.displayName,
  email: record.user.email, role: record.role, permissions: record.permissions,
  fullAccess: record.fullAccess, isActive: record.isActive,
  createdAt: record.createdAt, updatedAt: record.updatedAt,
});

async function actorAccess(actorId: string) {
  const access = await prisma.adminAccess.findUnique({ where: { userId: actorId } });
  if (!access || !access.isActive) throw AppError.forbidden("Active administrator access required");
  return access;
}

export const adminManagementController = {
  async listAdministrators(req: Request, res: Response, next: NextFunction) {
    try {
      const records = await prisma.adminAccess.findMany({
        where: { isActive: true },
        include: { user: { select: { id: true, username: true, fullName: true, displayName: true, email: true } } },
        orderBy: { createdAt: "asc" },
      });
      const currentAccess = await actorAccess(req.user!.sub);
      return ok(res, { administrators: records.map(safeAdmin), availablePermissions: PERMISSIONS, currentAccess: { fullAccess: currentAccess.fullAccess, permissions: currentAccess.permissions } });
    } catch (error) { next(error); }
  },

  async grantAdministrator(req: Request, res: Response, next: NextFunction) {
    try {
      const actorId = req.user!.sub;
      const actor = await actorAccess(actorId);
      const username = String(req.body.username || "").trim();
      const role = String(req.body.role || "CUSTOM_ADMIN").trim().slice(0, 40);
      const permissions: string[] = Array.isArray(req.body.permissions) ? [...new Set((req.body.permissions as unknown[]).filter((item): item is string => typeof item === "string"))] : [];
      const fullAccess = req.body.fullAccess === true;
      if (fullAccess && !actor.fullAccess) throw AppError.forbidden("Only a full-access administrator can grant full access");
      if (permissions.some((item: string) => !PERMISSIONS.includes(item as AdminPermission))) throw AppError.badRequest("One or more permissions are invalid");
      if (!actor.fullAccess && (permissions.some((item: string) => !actor.permissions.includes(item)) || fullAccess)) {
        throw AppError.forbidden("You cannot grant permissions you do not hold");
      }
      const target = await prisma.user.findFirst({ where: { username: { equals: username, mode: "insensitive" } }, select: { id: true, username: true, isAdmin: true, status: true } });
      if (!target) throw AppError.notFound("No MAX user found with that username");
      if (target.status !== "ACTIVE") throw AppError.badRequest("Suspended or inactive accounts cannot become administrators");
      if (target.id === actorId) throw AppError.badRequest("You cannot change your own administrator assignment here");
      const existingAccess = await prisma.adminAccess.findUnique({ where: { userId: target.id } });
      if (existingAccess?.isActive && !actor.fullAccess &&
        (existingAccess.fullAccess || existingAccess.permissions.some((permission) => !actor.permissions.includes(permission)))) {
        throw AppError.forbidden("You cannot replace an administrator with higher or different privileges");
      }
      const primaryOwnerId = await getPrimaryOwnerUserId();
      if (target.id === primaryOwnerId) throw AppError.forbidden("The primary owner assignment is protected");
      if (role === "SUPER_ADMIN" && !fullAccess) throw AppError.badRequest("The Super Admin role requires full access");
      const record = await prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: target.id }, data: { isAdmin: true } });
        const administrator = await tx.adminAccess.upsert({
          where: { userId: target.id },
          create: { userId: target.id, grantedById: actorId, role: fullAccess ? "SUPER_ADMIN" : role, permissions: fullAccess ? [] : permissions, fullAccess, isActive: true },
          update: { grantedById: actorId, role: fullAccess ? "SUPER_ADMIN" : role, permissions: fullAccess ? [] : permissions, fullAccess, isActive: true },
          include: { user: { select: { id: true, username: true, fullName: true, displayName: true, email: true } } },
        });
        const activeGrant = await tx.adminPlanGrant.findFirst({
          where: { userId: target.id, revokedAt: null, startsAt: { lte: new Date() }, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
          select: { id: true },
        });
        if (!activeGrant) await tx.adminPlanGrant.create({
          data: { userId: target.id, grantedById: actorId, tier: "ONE", reason: "Default administrator entitlement" },
        });
        return administrator;
      });
      await auditService.record("ADMIN_ACTION", { userId: target.id, metadata: { actorId, action: "ADMIN_ACCESS_GRANTED", role, permissions, fullAccess } });
      return ok(res, { administrator: safeAdmin(record) });
    } catch (error) { next(error); }
  },

  async updateAdministrator(req: Request, res: Response, next: NextFunction) {
    try {
      const actorId = req.user!.sub;
      const actor = await actorAccess(actorId);
      const targetId = req.params.userId;
      if (targetId === actorId) throw AppError.badRequest("You cannot modify your own administrator access");
      const current = await prisma.adminAccess.findUnique({ where: { userId: targetId }, include: { user: { select: { id: true, username: true } } } });
      if (!current) throw AppError.notFound("Administrator assignment not found");
      const primaryOwnerId = await getPrimaryOwnerUserId();
      if (current.user.id === primaryOwnerId) throw AppError.forbidden("The primary owner assignment is protected");
      if (!actor.fullAccess && (current.fullAccess || current.permissions.some(p => !actor.permissions.includes(p)))) {
        throw AppError.forbidden("You cannot modify an administrator with higher or different privileges");
      }
      if (req.body.revoke === true) {
        await prisma.$transaction([
          prisma.adminAccess.update({ where: { userId: targetId }, data: { isActive: false } }),
          prisma.user.update({ where: { id: targetId }, data: { isAdmin: false } }),
          prisma.adminPlanGrant.updateMany({ where: { userId: targetId, reason: "Default administrator entitlement", revokedAt: null }, data: { revokedAt: new Date() } }),
        ]);
        await auditService.record("ADMIN_ACTION", { userId: targetId, metadata: { actorId, action: "ADMIN_ACCESS_REVOKED" } });
        return ok(res, { revoked: true });
      }
      const permissions: string[] = Array.isArray(req.body.permissions) ? [...new Set((req.body.permissions as unknown[]).filter((item): item is string => typeof item === "string"))] : current.permissions;
      const fullAccess = req.body.fullAccess === true;
      if (fullAccess && !actor.fullAccess) throw AppError.forbidden("Only a full-access administrator can grant full access");
      if (permissions.some((p: string) => !PERMISSIONS.includes(p as AdminPermission))) throw AppError.badRequest("One or more permissions are invalid");
      if (!actor.fullAccess && permissions.some((p: string) => !actor.permissions.includes(p))) throw AppError.forbidden("You cannot grant permissions you do not hold");
      const nextRole = String(req.body.role || current.role).slice(0, 40);
      if (nextRole === "SUPER_ADMIN" && !fullAccess) throw AppError.badRequest("The Super Admin role requires full access");
      const updated = await prisma.adminAccess.update({
        where: { userId: targetId },
        data: { role: fullAccess ? "SUPER_ADMIN" : nextRole, permissions: fullAccess ? [] : permissions, fullAccess, isActive: true },
        include: { user: { select: { id: true, username: true, fullName: true, displayName: true, email: true } } },
      });
      const activeGrant = await prisma.adminPlanGrant.findFirst({
        where: { userId: targetId, revokedAt: null, startsAt: { lte: new Date() }, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
        select: { id: true },
      });
      if (!activeGrant) await prisma.adminPlanGrant.create({
        data: { userId: targetId, grantedById: actorId, tier: "ONE", reason: "Default administrator entitlement" },
      });
      await auditService.record("ADMIN_ACTION", { userId: targetId, metadata: { actorId, action: "ADMIN_ACCESS_UPDATED", role: updated.role, permissions: updated.permissions, fullAccess } });
      return ok(res, { administrator: safeAdmin(updated) });
    } catch (error) { next(error); }
  },

  async listSimulatorAccounts(_req: Request, res: Response, next: NextFunction) {
    try {
      const accounts = await prisma.simulatorAccount.findMany({
        where: { deletedAt: null },
        orderBy: { updatedAt: "desc" },
        take: 100,
        select: { id: true, username: true, fullName: true, displayName: true, planTier: true, configuration: true, expiresAt: true, createdAt: true, updatedAt: true },
      });
      return ok(res, { accounts });
    } catch (error) { next(error); }
  },

  async getSimulatorAccount(req: Request, res: Response, next: NextFunction) {
    try {
      const account = await prisma.simulatorAccount.findFirst({
        where: { id: req.params.simulatorId, deletedAt: null },
        select: { id: true, username: true, fullName: true, displayName: true, planTier: true, configuration: true, expiresAt: true, createdAt: true, updatedAt: true },
      });
      if (!account) throw AppError.notFound("Simulator account not found");
      return ok(res, { account });
    } catch (error) { next(error); }
  },

  async createSimulatorAccount(req: Request, res: Response, next: NextFunction) {
    try {
      const username = String(req.body.username || "").trim().toLowerCase();
      const fullName = String(req.body.fullName || "").trim();
      const displayName = typeof req.body.displayName === "string" ? req.body.displayName.trim() : null;
      const planTier = String(req.body.planTier || "FREE").toUpperCase();
      if (!/^[a-z0-9_.]{3,32}$/.test(username)) throw AppError.badRequest("Use a username containing 3–32 letters, numbers, underscores or dots");
      if (!fullName || fullName.length > 128) throw AppError.badRequest("Full name is required and must be 128 characters or fewer");
      if (!Object.prototype.hasOwnProperty.call(MAX_PLAN_CATALOG, planTier)) throw AppError.badRequest("Choose a valid MAX plan");
      const existing = await prisma.user.findFirst({ where: { username }, select: { id: true } });
      if (existing) throw AppError.badRequest("This username belongs to a real MAX Auth account");
      const expiresAt = req.body.expiresAt ? new Date(req.body.expiresAt) : null;
      if (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt <= new Date())) throw AppError.badRequest("Simulator expiry must be in the future");
      const configuration = req.body.configuration && typeof req.body.configuration === "object" && !Array.isArray(req.body.configuration) ? req.body.configuration : {};
      const account = await prisma.simulatorAccount.create({
        data: { username, fullName, displayName, planTier: planTier as keyof typeof MAX_PLAN_CATALOG, configuration, createdById: req.user!.sub, expiresAt },
        select: { id: true, username: true, fullName: true, displayName: true, planTier: true, configuration: true, expiresAt: true, createdAt: true },
      });
      await auditService.record("ADMIN_ACTION", { userId: req.user!.sub, metadata: { action: "SIMULATOR_ACCOUNT_CREATED", simulatorAccountId: account.id, username } });
      return ok(res, { account }, 201);
    } catch (error) { next(error); }
  },

  async updateSimulatorAccount(req: Request, res: Response, next: NextFunction) {
    try {
      const current = await prisma.simulatorAccount.findFirst({ where: { id: req.params.simulatorId, deletedAt: null } });
      if (!current) throw AppError.notFound("Simulator account not found");
      const data: any = {};
      if (req.body.fullName !== undefined) {
        const value = String(req.body.fullName).trim();
        if (!value || value.length > 128) throw AppError.badRequest("Full name is invalid");
        data.fullName = value;
      }
      if (req.body.displayName !== undefined) data.displayName = req.body.displayName === null ? null : String(req.body.displayName).trim().slice(0, 64);
      if (req.body.planTier !== undefined) {
        const tier = String(req.body.planTier).toUpperCase();
        if (!Object.prototype.hasOwnProperty.call(MAX_PLAN_CATALOG, tier)) throw AppError.badRequest("Choose a valid MAX plan");
        data.planTier = tier;
      }
      if (req.body.configuration !== undefined) {
        if (!req.body.configuration || typeof req.body.configuration !== "object" || Array.isArray(req.body.configuration)) throw AppError.badRequest("Configuration must be an object");
        data.configuration = req.body.configuration;
      }
      if (req.body.expiresAt !== undefined) {
        const expiry = req.body.expiresAt === null ? null : new Date(req.body.expiresAt);
        if (expiry && (!Number.isFinite(expiry.getTime()) || expiry <= new Date())) throw AppError.badRequest("Simulator expiry must be in the future");
        data.expiresAt = expiry;
      }
      const account = await prisma.simulatorAccount.update({
        where: { id: current.id }, data,
        select: { id: true, username: true, fullName: true, displayName: true, planTier: true, configuration: true, expiresAt: true, updatedAt: true },
      });
      await auditService.record("ADMIN_ACTION", { userId: req.user!.sub, metadata: { action: "SIMULATOR_ACCOUNT_UPDATED", simulatorAccountId: account.id } });
      return ok(res, { account });
    } catch (error) { next(error); }
  },

  async deleteSimulatorAccount(req: Request, res: Response, next: NextFunction) {
    try {
      const account = await prisma.simulatorAccount.findFirst({ where: { id: req.params.simulatorId, deletedAt: null }, select: { id: true, username: true } });
      if (!account) throw AppError.notFound("Simulator account not found");
      await prisma.simulatorAccount.update({ where: { id: account.id }, data: { deletedAt: new Date() } });
      await auditService.record("ADMIN_ACTION", { userId: req.user!.sub, metadata: { action: "SIMULATOR_ACCOUNT_DELETED", simulatorAccountId: account.id, username: account.username } });
      return ok(res, { deleted: true });
    } catch (error) { next(error); }
  },

  async listUserPlanGrants(req: Request, res: Response, next: NextFunction) {
    try {
      const user = await prisma.user.findUnique({
        where: { id: req.params.userId },
        select: { id: true, username: true, fullName: true, displayName: true, subscriptionTier: true, isAdmin: true },
      });
      if (!user) throw AppError.notFound("MAX user not found");
      const grants = await prisma.adminPlanGrant.findMany({
        where: { userId: user.id },
        include: { grantedBy: { select: { username: true } } },
        orderBy: { createdAt: "desc" },
        take: 100,
      });
      return ok(res, { user, grants: grants.map((grant) => ({
        id: grant.id, tier: grant.tier, reason: grant.reason, startsAt: grant.startsAt,
        expiresAt: grant.expiresAt, revokedAt: grant.revokedAt, createdAt: grant.createdAt,
        grantedBy: grant.grantedBy?.username ?? null,
        active: !grant.revokedAt && grant.startsAt <= new Date() && (!grant.expiresAt || grant.expiresAt > new Date()),
      })) });
    } catch (error) { next(error); }
  },

  async grantUserPlan(req: Request, res: Response, next: NextFunction) {
    try {
      const actorId = req.user!.sub;
      const targetId = req.params.userId;
      const tier = String(req.body.tier || "").toUpperCase();
      if (!Object.prototype.hasOwnProperty.call(MAX_PLAN_CATALOG, tier)) throw AppError.badRequest("Choose a valid MAX plan");
      if (tier === "FREE") throw AppError.badRequest("Use plan reset to remove paid access; FREE is not a paid grant");
      const target = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true, username: true, status: true } });
      if (!target) throw AppError.notFound("MAX user not found");
      if (target.status !== "ACTIVE") throw AppError.badRequest("Inactive accounts cannot receive plan grants");
      const expiresAt = req.body.expiresAt ? new Date(req.body.expiresAt) : null;
      if (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt <= new Date())) throw AppError.badRequest("Plan expiry must be a future date");
      const reason = typeof req.body.reason === "string" ? req.body.reason.trim().slice(0, 500) : null;
      const grant = await prisma.adminPlanGrant.create({
        data: { userId: target.id, grantedById: actorId, tier: tier as keyof typeof MAX_PLAN_CATALOG, expiresAt, reason },
        include: { grantedBy: { select: { username: true } } },
      });
      await auditService.record("ADMIN_ACTION", { userId: target.id, metadata: {
        actorId, action: "ADMIN_PLAN_GRANTED", tier, grantId: grant.id, expiresAt: expiresAt?.toISOString() ?? null, reason,
      } });
      return ok(res, { grant: { id: grant.id, tier: grant.tier, expiresAt: grant.expiresAt, reason, grantedBy: grant.grantedBy?.username ?? null } }, 201);
    } catch (error) { next(error); }
  },

  async revokeUserPlanGrant(req: Request, res: Response, next: NextFunction) {
    try {
      const actorId = req.user!.sub;
      const grant = await prisma.adminPlanGrant.findUnique({ where: { id: req.params.grantId } });
      if (!grant || grant.userId !== req.params.userId) throw AppError.notFound("Plan grant not found");
      if (grant.revokedAt) return ok(res, { revoked: true, alreadyRevoked: true });
      await prisma.adminPlanGrant.update({ where: { id: grant.id }, data: { revokedAt: new Date() } });
      await auditService.record("ADMIN_ACTION", { userId: grant.userId, metadata: {
        actorId, action: "ADMIN_PLAN_REVOKED", tier: grant.tier, grantId: grant.id,
      } });
      return ok(res, { revoked: true });
    } catch (error) { next(error); }
  },

  async listBroadcasts(_req: Request, res: Response, next: NextFunction) {
    try {
      const broadcasts = await prisma.adminBroadcast.findMany({
        take: 50, orderBy: { createdAt: "desc" },
        include: { author: { select: { username: true } }, _count: { select: { recipients: true } } },
      });
      return ok(res, { broadcasts: broadcasts.map(item => ({
        id: item.id, title: item.title, body: item.body, audience: item.audience,
        author: item.author.username, recipientCount: item._count.recipients, createdAt: item.createdAt,
      })) });
    } catch (error) { next(error); }
  },

  async listNewsletterSubscribers(req: Request, res: Response, next: NextFunction) {
    try {
      const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
      const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit || "25"), 10) || 25));
      const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 255) : "";
      const status = req.query.status === "ACTIVE" || req.query.status === "UNSUBSCRIBED" ? req.query.status : undefined;
      const where = { ...(status ? { status } : {}), ...(search ? { email: { contains: search, mode: "insensitive" as const } } : {}) };
      const [subscribers, total, active, unsubscribed] = await Promise.all([
        prisma.newsletterSubscriber.findMany({ where, orderBy: { subscribedAt: "desc" }, skip: (page - 1) * limit, take: limit, select: { id: true, email: true, userType: true, source: true, status: true, subscribedAt: true, unsubscribedAt: true } }),
        prisma.newsletterSubscriber.count({ where }),
        prisma.newsletterSubscriber.count({ where: { status: "ACTIVE" } }),
        prisma.newsletterSubscriber.count({ where: { status: "UNSUBSCRIBED" } }),
      ]);
      return ok(res, { subscribers, stats: { total: active + unsubscribed, active, unsubscribed }, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
    } catch (error) { next(error); }
  },

  async createBroadcast(req: Request, res: Response, next: NextFunction) {
    try {
      const authorId = req.user!.sub;
      const title = String(req.body.title || "").trim();
      const body = String(req.body.body || "").trim();
      const audience = req.body.audience === "ALL" ? "ALL" : req.body.audience === "NEWSLETTER" ? "NEWSLETTER" : "SELECTED";
      const idempotencyKey = typeof req.body.idempotencyKey === "string" ? req.body.idempotencyKey : null;
      if (idempotencyKey) {
        const previous = await prisma.adminBroadcast.findUnique({
          where: { idempotencyKey },
          include: { recipients: { select: { emailSentAt: true, emailError: true } }, _count: { select: { recipients: true } } },
        });
        if (previous) {
          if (previous.title !== title || previous.body !== body || previous.audience !== audience) {
            throw AppError.conflict("This broadcast request key was already used for a different announcement", "BROADCAST_IDEMPOTENCY_CONFLICT");
          }
          return ok(res, { broadcast: { id: previous.id, title: previous.title, createdAt: previous.createdAt, recipientCount: previous._count.recipients, emailSent: previous.recipients.filter(item => item.emailSentAt).length, emailFailed: previous.recipients.filter(item => item.emailError).length, alreadyProcessed: true } });
        }
      }
      if (title.length < 3 || title.length > 180 || !body || body.length > 12000) throw AppError.badRequest("Provide a title (3–180 characters) and message (up to 12,000 characters)");
      if (audience === "NEWSLETTER") {
        const subscribers = await prisma.newsletterSubscriber.findMany({
          where: { status: "ACTIVE" },
          select: { id: true, email: true },
          orderBy: { subscribedAt: "asc" },
        });
        if (!subscribers.length) throw AppError.badRequest("There are no active Newsletter subscribers");
        const broadcast = await prisma.adminBroadcast.create({
          data: { title, body, audience, authorId, ...(idempotencyKey ? { idempotencyKey } : {}) },
          select: { id: true, title: true, createdAt: true },
        });
        let emailSent = 0;
        let emailFailed = 0;
        let recipientCount = 0;
        for (const subscriber of subscribers) {
          const currentSubscriber = await prisma.newsletterSubscriber.findFirst({ where: { id: subscriber.id, status: "ACTIVE" }, select: { id: true, email: true } });
          if (!currentSubscriber) continue;
          const token = randomBytes(32).toString("hex");
          const tokenHash = createHash("sha256").update(token).digest("hex");
          const recipient = await prisma.adminBroadcastRecipient.create({
            data: { broadcastId: broadcast.id, newsletterSubscriberId: currentSubscriber.id, unsubscribeTokenHash: tokenHash },
            select: { id: true, emailSentAt: true },
          });
          recipientCount++;
          if (recipient.emailSentAt) continue;
          const unsubscribeUrl = `${env.APP_URL.replace(/\/$/, "")}/api/v1/newsletter/unsubscribe?token=${token}`;
          try {
            await mailService.send({
              to: currentSubscriber.email,
              subject: title,
              text: `${body}\n\nYou are receiving this because you joined the MAX AI Ecosystem waitlist. To unsubscribe, visit: ${unsubscribeUrl}`,
            });
            await prisma.adminBroadcastRecipient.update({ where: { id: recipient.id }, data: { emailSentAt: new Date(), emailError: null } });
            emailSent++;
          } catch (error) {
            const message = error instanceof Error ? error.message.slice(0, 900) : "Email delivery failed";
            await prisma.adminBroadcastRecipient.update({ where: { id: recipient.id }, data: { emailError: message } });
            emailFailed++;
          }
        }
        await auditService.record("ADMIN_ACTION", { userId: authorId, metadata: { action: "ADMIN_BROADCAST_SENT", broadcastId: broadcast.id, audience, recipientCount, emailSent, emailFailed } });
        return ok(res, { broadcast: { ...broadcast, recipientCount, emailSent, emailFailed, inAppNotifications: 0 } });
      }

      let users;
      if (audience === "ALL") {
        users = await prisma.user.findMany({ where: { status: "ACTIVE" }, select: { id: true, username: true, email: true, displayName: true } });
      } else {
        const usernames: string[] = Array.isArray(req.body.usernames) ? [...new Set((req.body.usernames as unknown[]).filter((u): u is string => typeof u === "string").map(u => u.trim().replace(/^@/, "").toLowerCase()).filter(Boolean))] : [];
        if (!usernames.length || usernames.length > 500) throw AppError.badRequest("Enter between 1 and 500 usernames");
        users = await prisma.user.findMany({ where: { username: { in: usernames }, status: "ACTIVE" }, select: { id: true, username: true, email: true, displayName: true } });
        const found = new Set(users.map(user => user.username.toLowerCase()));
        const missing = usernames.filter(name => !found.has(name));
        if (missing.length) throw AppError.badRequest("Some usernames were not found or are inactive", "BROADCAST_RECIPIENTS_INVALID", { usernames: missing });
      }
      if (!users.length) throw AppError.badRequest("There are no eligible recipients");
      const broadcast = await prisma.adminBroadcast.create({
        data: { title, body, audience, authorId, ...(idempotencyKey ? { idempotencyKey } : {}), recipients: { create: users.map(user => ({ userId: user.id })) } },
        select: { id: true, title: true, createdAt: true },
      });
      let emailSent = 0;
      let emailFailed = 0;
      for (const recipient of users) {
        try {
          await mailService.send({
            to: recipient.email, subject: title,
            text: `Hi ${recipient.displayName || recipient.username},\n\n${body}\n\nYou received this message from MAX Auth.`,
          });
          await prisma.adminBroadcastRecipient.update({ where: { broadcastId_userId: { broadcastId: broadcast.id, userId: recipient.id } }, data: { emailSentAt: new Date() } });
          emailSent++;
        } catch (error) {
          const message = error instanceof Error ? error.message.slice(0, 900) : "Email delivery failed";
          await prisma.adminBroadcastRecipient.update({ where: { broadcastId_userId: { broadcastId: broadcast.id, userId: recipient.id } }, data: { emailError: message } });
          emailFailed++;
        }
      }
      await auditService.record("ADMIN_ACTION", { userId: authorId, metadata: { action: "ADMIN_BROADCAST_SENT", broadcastId: broadcast.id, audience, recipientCount: users.length, emailSent, emailFailed } });
      return ok(res, { broadcast: { ...broadcast, recipientCount: users.length, emailSent, emailFailed } });
    } catch (error) { next(error); }
  },
};
