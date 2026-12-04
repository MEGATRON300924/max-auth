import { createHash, timingSafeEqual } from "crypto";
import { NextFunction, Request, Response } from "express";
import { prisma } from "../database/prisma";
import { AppError } from "../utils/AppError";

function hashSecret(secret: string) {
  return createHash("sha256").update(secret, "utf8").digest();
}

function matchesSecret(secret: string, storedHash: string) {
  const candidate = hashSecret(secret);
  const stored = Buffer.from(storedHash, "hex");
  return candidate.length === stored.length && timingSafeEqual(candidate, stored);
}

/** Server-to-server authentication for approved MAX partners. */
export async function authenticatePartner(req: Request, _res: Response, next: NextFunction) {
  try {
    const clientId = req.header("x-max-partner-client-id");
    const clientSecret = req.header("x-max-partner-client-secret");
    if (!clientId || !clientSecret || clientId.length > 100 || clientSecret.length > 256) {
      return next(AppError.unauthorized("Partner credentials are required", "PARTNER_AUTH_REQUIRED"));
    }

    const credential = await prisma.partnerIntegrationCredential.findUnique({
      where: { clientId },
      include: {
        application: {
          include: {
            business: { select: { id: true, businessId: true, status: true } }
          }
        }
      }
    });
    if (!credential || credential.revokedAt || (credential.expiresAt && credential.expiresAt <= new Date()) ||
        credential.application.status !== "APPROVED" || credential.application.business.status !== "ACTIVE" ||
        !matchesSecret(clientSecret, credential.secretHash)) {
      return next(AppError.unauthorized("Partner credentials are invalid, expired, or inactive", "PARTNER_AUTH_INVALID"));
    }

    await prisma.partnerIntegrationCredential.update({
      where: { id: credential.id },
      data: { lastUsedAt: new Date() }
    });

    req.partner = {
      applicationId: credential.applicationId,
      businessId: credential.application.businessId,
      businessKey: credential.application.business.businessId,
      integrationName: credential.application.integrationName,
      scopes: credential.application.approvedScopes
    };
    return next();
  } catch (error) {
    return next(error);
  }
}
