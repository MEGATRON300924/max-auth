import { randomBytes, createHash } from "crypto";
import { Request, Response, NextFunction } from "express";
import { prisma } from "../database/prisma";
import { AppError } from "../utils/AppError";
import { ok } from "../utils/response";
import { hashPassword } from "../security/password";
import { oauthService } from "../services/oauth.service";

const ALLOWED_SCOPES = new Set([
  "hosting.servers.read",
  "hosting.console.read",
  "hosting.files.read",
  "hosting.plugins.install",
  "hosting.config.write",
  "hosting.server.control",
  "hosting.knowledge.write",
  "partner.services.read",
  "partner.accounts.provision",
  "partner.actions.execute"
]);

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export const partnerIntegrationController = {
  async apply(req: Request, res: Response, next: NextFunction) {
    try {
      const { businessId, integrationName, websiteUrl, callbackUrl, connectorBaseUrl, description, requestedScopes } = req.body;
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
            data: { integrationName, websiteUrl, callbackUrl: callbackUrl || null, connectorBaseUrl, description, requestedScopes: scopes, approvedScopes: [], status: "PENDING", reviewNote: null, reviewedById: null, reviewedAt: null, requestedById: req.user!.sub }
          })
        : await prisma.partnerIntegrationApplication.create({
            data: { businessId, requestedById: req.user!.sub, integrationName, websiteUrl, callbackUrl: callbackUrl || null, connectorBaseUrl, description, requestedScopes: scopes }
          });
      return ok(res, { application }, 201);
    } catch (error) { next(error); }
  },

  async listMine(req: Request, res: Response, next: NextFunction) {
    try {
      const applications = await prisma.partnerIntegrationApplication.findMany({
        where: { business: { memberships: { some: { userId: req.user!.sub, status: "ACTIVE", role: { in: ["OWNER", "ADMINISTRATOR"] } } } } },
        include: { business: { select: { businessId: true, displayName: true, verificationStatus: true } }, oauthClient: { select: { clientId: true, redirectUris: true, scopes: true, isActive: true } }, credentials: { select: { id: true, label: true, clientId: true, createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true } } },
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

  async createAccountLink(req: Request, res: Response, next: NextFunction) {
    try {
      if (!req.partner) throw AppError.unauthorized("Partner authentication context is missing");
      const token = req.header("authorization")?.replace(/^Bearer\s+/i, "").trim();
      if (!token) throw AppError.unauthorized("A MAX customer access token is required", "MAX_CUSTOMER_TOKEN_REQUIRED");
      const application = await prisma.partnerIntegrationApplication.findUnique({
        where: { id: req.partner.applicationId },
        include: { oauthClient: { select: { clientId: true, isActive: true } } }
      });
      if (!application || application.status !== "APPROVED" || !application.oauthClient?.isActive) {
        throw AppError.forbidden("This partner integration is not active");
      }
      const identity = await oauthService.introspect(token);
      if (!identity.active || identity.client_id !== application.oauthClient.clientId ||
          !identity.scopes.includes("openid") || !identity.scopes.includes("profile")) {
        throw AppError.forbidden("The MAX access token was not issued to this partner or lacks identity consent", "PARTNER_CUSTOMER_CONSENT_REQUIRED");
      }
      const { partnerCustomerId, externalAccountId } = req.body;
      const existing = await prisma.partnerAccountLink.findUnique({
        where: { applicationId_partnerCustomerId: { applicationId: application.id, partnerCustomerId } }
      });
      if (existing && !existing.revokedAt && existing.userId !== identity.user.id) {
        throw AppError.conflict("This hosting customer is already linked to a different MAX account");
      }
      const now = new Date();
      const link = await prisma.$transaction(async (tx) => {
        const saved = await tx.partnerAccountLink.upsert({
          where: { applicationId_partnerCustomerId: { applicationId: application.id, partnerCustomerId } },
          create: {
            applicationId: application.id,
            userId: identity.user.id,
            partnerCustomerId,
            externalAccountId: externalAccountId || null,
            consentedScopes: identity.scopes,
            consentedAt: now
          },
          update: {
            userId: identity.user.id,
            externalAccountId: externalAccountId || null,
            consentedScopes: identity.scopes,
            consentedAt: now,
            revokedAt: null
          }
        });
        await tx.auditLog.create({
          data: { userId: identity.user.id, action: "ADMIN_ACTION", metadata: { action: "PARTNER_ACCOUNT_LINKED", applicationId: application.id, partnerCustomerId, linkId: saved.id } }
        });
        return saved;
      });
      return ok(res, { link: { id: link.id, partnerCustomerId: link.partnerCustomerId, linked: true, consentedAt: link.consentedAt } }, 201);
    } catch (error) { next(error); }
  },

  async revokePartnerAccountLink(req: Request, res: Response, next: NextFunction) {
    try {
      if (!req.partner) throw AppError.unauthorized("Partner authentication context is missing");
      const link = await prisma.partnerAccountLink.findUnique({
        where: { applicationId_partnerCustomerId: { applicationId: req.partner.applicationId, partnerCustomerId: req.params.partnerCustomerId } }
      });
      if (!link || link.revokedAt) throw AppError.notFound("Active partner account link not found");
      await prisma.partnerAccountLink.update({ where: { id: link.id }, data: { revokedAt: new Date() } });
      await prisma.auditLog.create({
        data: { userId: link.userId, action: "ADMIN_ACTION", metadata: { action: "PARTNER_ACCOUNT_UNLINKED", applicationId: req.partner.applicationId, partnerCustomerId: link.partnerCustomerId, linkId: link.id } }
      });
      return ok(res, { unlinked: true });
    } catch (error) { next(error); }
  },

  async listAccountLinks(req: Request, res: Response, next: NextFunction) {
    try {
      const links = await prisma.partnerAccountLink.findMany({
        where: { userId: req.user!.sub, revokedAt: null },
        include: { application: { select: { integrationName: true, websiteUrl: true, business: { select: { displayName: true, businessId: true } } } } },
        orderBy: { consentedAt: "desc" }
      });
      return ok(res, { links: links.map((link) => ({
        id: link.id,
        partnerCustomerId: link.partnerCustomerId,
        externalAccountId: link.externalAccountId,
        consentedAt: link.consentedAt,
        partner: { name: link.application.integrationName, websiteUrl: link.application.websiteUrl, businessName: link.application.business.displayName, businessId: link.application.business.businessId }
      })) });
    } catch (error) { next(error); }
  },

  async revokeUserAccountLink(req: Request, res: Response, next: NextFunction) {
    try {
      const link = await prisma.partnerAccountLink.findFirst({
        where: { id: req.params.linkId, userId: req.user!.sub, revokedAt: null },
        include: { application: { select: { oauthClientId: true } } }
      });
      if (!link) throw AppError.notFound("Active partner account link not found");
      if (link.application.oauthClientId) {
        const consent = await prisma.oAuthConsent.findFirst({
          where: { clientId: link.application.oauthClientId, userId: req.user!.sub, revokedAt: null }
        });
        if (consent) {
          await oauthService.revokeConsent(req.user!.sub, consent.id);
        } else {
          await prisma.partnerAccountLink.updateMany({ where: { applicationId: link.applicationId, userId: req.user!.sub, revokedAt: null }, data: { revokedAt: new Date() } });
        }
      } else {
        await prisma.partnerAccountLink.updateMany({ where: { applicationId: link.applicationId, userId: req.user!.sub, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      await prisma.auditLog.create({
        data: { userId: req.user!.sub, action: "ADMIN_ACTION", metadata: { action: "PARTNER_ACCOUNT_LINK_REVOKED_BY_USER", applicationId: link.applicationId, linkId: link.id } }
      });
      return ok(res, { revoked: true, partnerAccessRevoked: true });
    } catch (error) { next(error); }
  },

  async rotateOAuthClientSecret(req: Request, res: Response, next: NextFunction) {
    try {
      const application = await prisma.partnerIntegrationApplication.findUnique({
        where: { id: req.params.applicationId },
        select: { id: true, businessId: true, status: true, oauthClientId: true }
      });
      if (!application || !application.oauthClientId) throw AppError.notFound("Partner OAuth client not found");
      const membership = await prisma.businessMembership.findFirst({
        where: { businessId: application.businessId, userId: req.user!.sub, status: "ACTIVE", role: { in: ["OWNER", "ADMINISTRATOR"] } }
      });
      if (!membership) throw AppError.forbidden("Only the partner business owner or administrator can rotate OAuth credentials");
      if (application.status !== "APPROVED") throw AppError.conflict("OAuth credentials can only be rotated for an approved partner");
      const secret = randomBytes(48).toString("base64url");
      const now = new Date();
      const client = await prisma.$transaction(async (tx) => {
        const updated = await tx.oAuthClient.update({
          where: { id: application.oauthClientId! },
          data: { clientSecretHash: await hashPassword(secret) }
        });
        await tx.oAuthAccessToken.updateMany({ where: { clientId: updated.id, revokedAt: null }, data: { revokedAt: now } });
        await tx.oAuthRefreshToken.updateMany({ where: { clientId: updated.id, revokedAt: null }, data: { revokedAt: now } });
        await tx.oAuthAuthorizationCode.deleteMany({ where: { clientId: updated.id } });
        await tx.auditLog.create({ data: { userId: req.user!.sub, action: "ADMIN_ACTION", metadata: { action: "PARTNER_OAUTH_SECRET_ROTATED", applicationId: application.id, businessId: application.businessId, oauthClientId: updated.id } } });
        return updated;
      });
      return ok(res, { oauth: { clientId: client.clientId, clientSecret: secret, shownOnce: true, activeSessionsRevoked: true } });
    } catch (error) { next(error); }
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
        await prisma.partnerAccountLink.updateMany({ where: { applicationId: current.id, revokedAt: null }, data: { revokedAt: now } });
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
              scopes: ["openid", "profile", "email", "offline_access", ...scopes],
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
