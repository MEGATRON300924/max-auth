import { Router } from "express";
import { z } from "zod";
import { authenticate } from "../middleware/authenticate";
import { validate } from "../middleware/validate";
import { requirePlatformOwner } from "../middleware/requirePlatformOwner";
import { authenticatePartner } from "../middleware/authenticatePartner";
import { partnerIntegrationController } from "../controllers/partnerIntegration.controller";

const router = Router();
const applySchema = z.object({ body: z.object({
  businessId: z.string().uuid(),
  integrationName: z.string().trim().min(2).max(120),
  websiteUrl: z.string().url().max(2048).refine((value) => value.startsWith("https://"), "HTTPS is required"),
  callbackUrl: z.string().url().max(2048).refine((value) => value.startsWith("https://"), "HTTPS is required"),
  connectorBaseUrl: z.string().url().max(2048).refine((value) => value.startsWith("https://"), "HTTPS is required"),
  description: z.string().trim().min(20).max(2000),
  requestedScopes: z.array(z.string().min(1).max(80)).min(1).max(10)
}) });
const reviewSchema = z.object({ params: z.object({ applicationId: z.string().uuid() }), body: z.object({
  decision: z.enum(["APPROVE", "REJECT", "SUSPEND"]),
  approvedScopes: z.array(z.string().min(1).max(80)).max(10).default([]),
  reviewNote: z.string().trim().max(1000).optional()
}) });

router.get("/partner/identity", authenticatePartner, partnerIntegrationController.partnerIdentity);
router.post("/partner/account-links", authenticatePartner, validate(z.object({ body: z.object({ partnerCustomerId: z.string().trim().min(1).max(180), externalAccountId: z.string().trim().min(1).max(180).optional() }) })), partnerIntegrationController.createAccountLink);
router.delete("/partner/account-links/:partnerCustomerId", authenticatePartner, validate(z.object({ params: z.object({ partnerCustomerId: z.string().min(1).max(180) }) })), partnerIntegrationController.revokePartnerAccountLink);
router.use(authenticate);
router.post("/applications", validate(applySchema), partnerIntegrationController.apply);
router.get("/applications", partnerIntegrationController.listMine);
router.get("/account-links", partnerIntegrationController.listAccountLinks);
router.delete("/account-links/:linkId", validate(z.object({ params: z.object({ linkId: z.string().uuid() }) })), partnerIntegrationController.revokeUserAccountLink);
router.post("/applications/:applicationId/credentials/rotate", validate(z.object({ params: z.object({ applicationId: z.string().uuid() }) })), partnerIntegrationController.rotateCredentials);
router.post("/applications/:applicationId/oauth/rotate", validate(z.object({ params: z.object({ applicationId: z.string().uuid() }) })), partnerIntegrationController.rotateOAuthClientSecret);
router.get("/admin/applications", requirePlatformOwner, partnerIntegrationController.listForOwner);
router.patch("/admin/applications/:applicationId/review", requirePlatformOwner, validate(reviewSchema), partnerIntegrationController.review);

export default router;
