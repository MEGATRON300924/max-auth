import { AuditAction, Prisma } from "@prisma/client";
import { prisma } from "../database/prisma";
import { AppError } from "../utils/AppError";

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export const interestProfileConsentService = {
  async update(userId: string, enabled: boolean, context: { ipAddress?: string; userAgent?: string } = {}) {
    const now = new Date();
    const timestamp = now.toISOString();

    return prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, status: true }
      });
      if (!user || user.status !== "ACTIVE") {
        throw AppError.notFound("Active MAX Account not found");
      }

      const current = await tx.aIProfile.findUnique({
        where: { userId },
        select: { preferences: true, connectedServices: true }
      });
      const preferences = asRecord(current?.preferences);
      const personalization = asRecord(preferences.personalization);
      const previousConsent = asRecord(personalization.interestProfile);
      const interestProfile = {
        ...previousConsent,
        enabled,
        consentedAt: enabled ? timestamp : (typeof previousConsent.consentedAt === "string" ? previousConsent.consentedAt : null),
        revokedAt: enabled ? null : timestamp,
        updatedAt: timestamp,
        version: 1
      };
      const nextPreferences = {
        ...preferences,
        personalization: {
          ...personalization,
          interestProfile
        }
      };

      const profile = await tx.aIProfile.upsert({
        where: { userId },
        create: {
          userId,
          preferences: nextPreferences as Prisma.InputJsonValue,
          ...(!enabled ? { connectedServices: {} as Prisma.InputJsonValue } : {})
        },
        update: {
          preferences: nextPreferences as Prisma.InputJsonValue,
          ...(!enabled ? { connectedServices: {} as Prisma.InputJsonValue } : {})
        }
      });

      await tx.auditLog.create({
        data: {
          action: AuditAction.PROFILE_UPDATED,
          userId,
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
          metadata: {
            feature: "interest_profile",
            consent: enabled ? "granted" : "revoked",
            version: 1
          } as Prisma.InputJsonValue
        }
      });

      return {
        enabled,
        consentedAt: interestProfile.consentedAt,
        revokedAt: interestProfile.revokedAt,
        updatedAt: timestamp,
        profile
      };
    });
  }
};
