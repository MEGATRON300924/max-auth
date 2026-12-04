import { randomBytes, createHash } from "crypto";
import { Request, Response, NextFunction } from "express";
import { prisma } from "../database/prisma";
import { AppError } from "../utils/AppError";
import { ok } from "../utils/response";
import { hashPassword } from "../security/password";

const ALLOWED_SCOPES = new Set([
  "hosting.servers.read",
  "hosting.console.read",
  "hosting.files.read",
  "hosting.plugins.install",
  "hosting.config.write",
  "hosting.server.control",
  "hosting.knowledge.write"
]);

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export const partnerIntegrationController = {
  async apply(req: Request, res: Response, next: NextFunction) {
    try {
      const { businessId, integrationName, websiteUrl, callbackUrl, description, requestedScopes } = req.body;
      const membership = await prisma.businessMembership.findFirst({
        where: {
          businessId,
          userId: req.user!.sub,
          status: "ACTIVE",
          role: { in: ["OWNER", "ADMINISTRATOR"] }
        },
        include: { business: { select: { id: true, status: true, verificationStatus: true } } }
      });
      if (!membership || membership.business.status !== "ACTIVE" || membership.business.verificationStatus !== "VERIFIED") {
        throw AppError.forbidden("An active, verified MAX Business and owner or administrator membership are required");
      }
      const scopes = [...new Set(requestedScopes as string[])];
      const invalid = scopes.filter((scope) => !ALLOWED_SCOPES.has(scope));
      if (invalid.length) throw AppError.badRequest("One or more requested scopes are not supported", "INVALID_PARTNER_SCOPES", invalid);
      const existing = await prisma.partnerIntegrationApplication.findUnique({ where: { businessId } });
      if (existing && ["PENDING", "APPROVED", "SUSPENDED"].includes(existing.status)) {
        throw AppError.conflict("This business already has an active partner integration application");
      }
      const application = existing
        ? await prisma.partnerIntegrationApplication.update({
            where: { id: existing.id },
            data: { integrationName, websiteUrl, callbackUrl: callbackUrl || null, description, requestedScopes: scopes, approvedScopes: [], status: "PENDING", reviewNote: null, reviewedById: null, reviewedAt: null, requestedById: req.user!.sub }
          })
        : await prisma.partnerIntegrationApplication.create({
            data: { businessId, requestedById: req.user!.sub, integrationName, websiteUrl, callbackUrl: callbackUrl || null, description, requestedScopes: scopes }
          });
      return ok(res, { application }, 201);
    } catch (error) { next(error); }
  },

  async listMine(req: Request, res: Response, next: NextFunction) {
    try {
      const applications = await prisma.partnerIntegrationApplication.findMany({
        where: { business: { memberships: { some: { userId: req.user!.sub, status: "ACTIVE", role: { in: ["OWNER", "ADMINISTRATOR"] } } } } },
        include: { business: { select: { businessId: true, displayName: true, verificationStatus: true } }, credentials: { select: { id: true, label: true, clientId: true, createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true } } },
        orderBy: { createdAt: "desc" }
      });
      return ok(res, { applications });
    } catch (error) { next(error); }
  },

  async rotateCredentials(req: Request, res: Response, next: NextFunction) {
    try {
      const application = await prisma.partnerIntegrationApplication.findUnique({
        where: { id: req.params.applicationId },
        select: { id: true, businessId: true, status: true }
      });
      if (!application) throw AppError.notFound("Partner integration application not found");
      const membership = await prisma.businessMembership.findFirst({
        where: { businessId: application.businessId, userId: req.user!.sub, status: "ACTIVE", role: { in: ["OWNER", "ADMINISTRATOR"] } }
      });
      if (!membership) throw AppError.forbidden("Only the partner business owner or administrator can rotate credentials");
      if (application.status !== "APPROVED") throw AppError.conflict("Credentials can only be rotated for an approved partner integration");

      const clientId = "maxp_" + randomBytes(18).toString("hex");
      const clientSecret = randomBytes(48).toString("base64url");
      const now = new Date();
      const credential = await prisma.$transaction(async (tx) => {
        await tx.partnerIntegrationCredential.updateMany({
          where: { applicationId: application.id, revokedAt: null },
          data: { revokedAt: now }
        });
        const created = await tx.partnerIntegrationCredential.create({
          data: { applicationId: application.id, label: "Rotated production credential", clientId, secretHash: digest(clientSecret) }
        });
        await tx.auditLog.create({
          data: { userId: req.user!.sub, action: "ADMIN_ACTION", metadata: { action: "PARTNER_CREDENTIAL_ROTATED", applicationId: application.id, businessId: application.businessId, credentialId: created.id } }
        });
        return created;
      });
      return ok(res, { credential: { id: credential.id, clientId, clientSecret, shownOnce: true } });
    } catch (error) { next(error); }
  },

  partnerIdentity(req: Request, res: Response) {
    if (!req.partner) throw AppError.unauthorized("Partner authentication context is missing");
    return ok(res, { partner: req.partner });
  },

  async listForOwner(req: Request, res: Response, next: NextFunction) {
    try {
      const applications = await prisma.partnerIntegrationApplication.findMany({
        include: { business: { select: { businessId: true, displayName: true, legalName: true, email: true, websiteUrl: true, verificationStatus: true } }, requestedBy: { select: { id: true, username: true, email: true } } },
        orderBy: [{ status: "asc" }, { createdAt: "asc" }]
      });
      return ok(res, { applications });
    } catch (error) { next(error); }
  },

  async review(req: Request, res: Response, next: NextFunction) {
    try {
      const { decision, approvedScopes, reviewNote } = req.body;
      const current = await prisma.partnerIntegrationApplication.findUnique({ where: { id: req.params.applicationId } });
      if (!current) throw AppError.notFound("Partner integration application not found");
      if (decision === "SUSPEND") {
        if (current.status !== "APPROVED") throw AppError.conflict("Only approved partner integrations can be suspended");
        const now = new Date();
        const application = await prisma.partnerIntegrationApplication.update({ where: { id: current.id }, data: { status: "SUSPENDED", approvedScopes: [], reviewNote: reviewNote || null, reviewedById: req.user!.sub, reviewedAt: now } });
        await prisma.partnerIntegrationCredential.updateMany({ where: { applicationId: current.id, revokedAt: null }, data: { revokedAt: now } });
        if (current.oauthClientId) await prisma.oAuthClient.update({ where: { id: current.oauthClientId }, data: { isActive: false } });
        await prisma.auditLog.create({ data: { userId: req.user!.sub, action: "ADMIN_ACTION", metadata: { action: "PARTNER_INTEGRATION_SUSPENDED", applicationId: current.id, businessId: current.businessId } } });
        return ok(res, { application });
      }
      if (current.status !== "PENDING") throw AppError.conflict("Only pending partner applications can be approved or rejected");
      const scopes = [...new Set(approvedScopes as string[])];
      if (decision === "APPROVE") {
        const invalid = scopes.filter((scope) => !current.requestedScopes.includes(scope) || !ALLOWED_SCOPES.has(scope));
        if (invalid.length || scopes.length === 0) throw AppError.badRequest("Approved scopes must be a non-empty subset of the requested scopes", "INVALID_APPROVED_SCOPES", invalid);
        if (!current.callbackUrl || !current.callbackUrl.startsWith("https://")) {
          throw AppError.badRequest("A verified HTTPS customer OAuth callback URL is required before approval", "PARTNER_CALLBACK_REQUIRED");
        }
        const secret = randomBytes(48).toString("base64url");
        const clientId = "maxp_" + randomBytes(18).toString("hex");
        const oauthClientId = "max_client_partner_" + randomBytes(18).toString("hex");
        const oauthClientSecret = randomBytes(48).toString("base64url");
        const result = await prisma.$transaction(async (tx) => {
          const oauthClient = await tx.oAuthClient.create({
            data: {
              clientId: oauthClientId,
              clientSecretHash: await hashPassword(oauthClientSecret),
              name: current.integrationName,
              ownerId: current.requestedById,
              redirectUris: [current.callbackUrl!],
              scopes: ["openid", "profile", "email"],
              isConfidential: true
            }
          });
          const application = await tx.partnerIntegrationApplication.update({
            where: { id: current.id },
            data: { status: "APPROVED", approvedScopes: scopes, oauthClientId: oauthClient.id, reviewNote: reviewNote || null, reviewedById: req.user!.sub, reviewedAt: new Date() }
          });
          const credential = await tx.partnerIntegrationCredential.create({
            data: { applicationId: current.id, label: "Primary production credential", clientId, secretHash: digest(secret) }
          });
          await tx.auditLog.create({ data: { userId: req.user!.sub, action: "ADMIN_ACTION", metadata: { action: "PARTNER_INTEGRATION_APPROVED", applicationId: current.id, businessId: current.businessId, approvedScopes: scopes, oauthClientId: oauthClient.id } } });
          return { application, credential, oauthClient };
        });
        return ok(res, {
          application: result.application,
          credential: { id: result.credential.id, clientId, clientSecret: secret, shownOnce: true },
          oauth: { clientId: result.oauthClient.clientId, clientSecret: oauthClientSecret, redirectUri: current.callbackUrl, scopes: result.oauthClient.scopes, shownOnce: true }
        });
      }
      const application = await prisma.partnerIntegrationApplication.update({
        where: { id: current.id },
        data: { status: "REJECTED", approvedScopes: [], reviewNote: reviewNote || null, reviewedById: req.user!.sub, reviewedAt: new Date() }
      });
      await prisma.auditLog.create({ data: { userId: req.user!.sub, action: "ADMIN_ACTION", metadata: { action: "PARTNER_INTEGRATION_REJECTED", applicationId: current.id, businessId: current.businessId } } });
      return ok(res, { application });
    } catch (error) { next(error); }
  }
};
