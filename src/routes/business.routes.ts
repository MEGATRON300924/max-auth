import { Router } from "express";
import { z } from "zod";
import { BusinessMemberRole } from "@prisma/client";
import { businessController } from "../controllers/business.controller";
import { authenticateBrowserOAuth } from "../middleware/authenticate";
import { validate } from "../middleware/validate";
import { sensitiveActionRateLimiter } from "../middleware/rateLimiter";

const router = Router();
const createSchema = z.object({ body: z.object({
  legalName: z.string().trim().min(2).max(180),
  displayName: z.string().trim().min(2).max(120),
  handle: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/).optional(),
  email: z.string().trim().email().max(254),
  phone: z.string().trim().min(7).max(40),
  country: z.string().trim().length(2),
  address: z.string().trim().min(5).max(500),
  businessType: z.string().trim().min(2).max(80),
  websiteUrl: z.string().url().max(2048).optional(),
  logoUrl: z.string().url().max(2048).optional(),
  description: z.string().trim().max(2000).optional(),
  registrationNumber: z.string().trim().max(120).optional(),
}) });
const updateSchema = z.object({ body: z.object({
  legalName: z.string().trim().min(2).max(180).optional(),
  displayName: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().max(254).optional(),
  phone: z.string().trim().min(7).max(40).optional(),
  country: z.string().trim().length(2).optional(),
  address: z.string().trim().min(5).max(500).nullable().optional(),
  businessType: z.string().trim().min(2).max(80).optional(),
  websiteUrl: z.string().url().max(2048).nullable().optional(),
  logoUrl: z.string().url().max(2048).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  registrationNumber: z.string().trim().max(120).nullable().optional(),
  publicProfileEnabled: z.boolean().optional(),
  publicProfileTagline: z.string().trim().max(180).nullable().optional(),
  publicProfileMission: z.string().trim().max(1000).nullable().optional(),
  publicProfileLaunchDate: z.string().date().nullable().optional(),
  publicProfileServices: z.array(z.string().trim().min(1).max(100)).max(12).optional(),
  publicProfileSocialLinks: z.record(z.string().url().max(2048)).nullable().optional(),
}).refine((body) => Object.keys(body).length > 0, "At least one business field is required") });
const verifySchema = z.object({ body: z.object({ token: z.string().min(32).max(256) }) });
const inviteSchema = z.object({ body: z.object({ email: z.string().trim().email().max(254), role: z.nativeEnum(BusinessMemberRole).refine((role) => role !== BusinessMemberRole.OWNER, "Ownership must be transferred separately") }) });
const acceptInvitationSchema = z.object({ body: z.object({ token: z.string().min(32).max(256) }) });
const memberRoleSchema = z.object({ body: z.object({ role: z.nativeEnum(BusinessMemberRole) }) });
const transferSchema = z.object({ body: z.object({ membershipId: z.string().uuid() }) });
const logoSchema = z.object({ body: z.object({ contentType: z.string().min(1).max(64), data: z.string().min(1).max(700000) }) });

// Organisation logos are public brand assets; uploads/removals remain owner/admin-only.
router.get("/:businessId/logo", businessController.publicLogo);

// Published business profiles are readable without an account.
router.get("/public/:handle", businessController.publicProfile);

// Email verification is token-based and can be completed before signing in.
router.post("/:businessId/verify-email", sensitiveActionRateLimiter, validate(verifySchema), businessController.verifyEmail);

router.use(authenticateBrowserOAuth);
router.get("/", businessController.list);
router.get("/context", businessController.context);
router.post("/", sensitiveActionRateLimiter, validate(createSchema), businessController.create);
router.post("/invitations/accept", sensitiveActionRateLimiter, validate(acceptInvitationSchema), businessController.acceptInvitation);
router.post("/:businessId/logo", sensitiveActionRateLimiter, validate(logoSchema), businessController.uploadLogo);
router.delete("/:businessId/logo", sensitiveActionRateLimiter, businessController.removeLogo);
router.get("/:businessId", businessController.get);
router.patch("/:businessId", validate(updateSchema), businessController.update);
router.post("/:businessId/resend-email-verification", sensitiveActionRateLimiter, businessController.resendEmailVerification);
router.get("/:businessId/members", businessController.members);
router.post("/:businessId/invitations", sensitiveActionRateLimiter, validate(inviteSchema), businessController.invite);
router.get("/:businessId/invitations", businessController.invitations);
router.delete("/:businessId/invitations/:invitationId", businessController.revokeInvitation);
router.patch("/:businessId/members/:membershipId", validate(memberRoleSchema), businessController.updateMember);
router.delete("/:businessId/members/:membershipId", businessController.removeMember);
router.post("/:businessId/transfer-ownership", sensitiveActionRateLimiter, validate(transferSchema), businessController.transferOwnership);
router.get("/:businessId/apps", businessController.apps);
router.delete("/:businessId/apps/:connectionId", businessController.revokeApp);
router.get("/:businessId/audit-logs", businessController.auditLogs);

export default router;
