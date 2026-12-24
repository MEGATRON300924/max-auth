import { Prisma } from "@prisma/client";
import { prisma } from "../database/prisma";
import { userRepository } from "../repositories/user.repository";
import { AppError } from "../utils/AppError";
import { auditService } from "./audit.service";
import { mailService } from "./mail.service";
import { logger } from "../utils/logger";

export const userService = {
  async getProfile(userId: string) {
    const user = await userRepository.findById(userId);
    if (!user) throw AppError.notFound("User not found");
    return user;
  },

  async updateProfile(
    userId: string,
    data: {
      displayName?: string;
      avatarUrl?: string;
      country?: string;
      language?: string;
      timezone?: string;
    },
    ctx: { ipAddress?: string; userAgent?: string }
  ) {
    const existing = await userRepository.findById(userId);
    if (!existing) throw AppError.notFound("User not found");

    let user;
    let regionChangeEmailId: string | null = null;
    let regionChange: { changed: boolean; previousCountry: string | null; country: string; regionalPricingEligibleAt: Date | null; countryChangeAllowedAt: Date | null } | null = null;
    const requestedCountry = data.country?.toUpperCase();
    const countryChanged = Boolean(requestedCountry && requestedCountry !== existing.country);

    if (countryChanged && existing.country) {
      const now = new Date();
      if (existing.countryChangeAllowedAt && now < existing.countryChangeAllowedAt) {
        throw AppError.badRequest(
          `You can change your country again after ${existing.countryChangeAllowedAt.toISOString()}.`
        );
      }
      const eligibleAt = new Date(now);
      eligibleAt.setMonth(eligibleAt.getMonth() + 6);
      const allowedAt = new Date(now);
      allowedAt.setFullYear(allowedAt.getFullYear() + 1);
      const result = await prisma.$transaction(async (tx) => {
        const updated = await tx.user.update({
          where: { id: userId },
          data: {
            ...data,
            country: requestedCountry,
            pricingCountry: existing.pricingCountry || existing.country,
            countryChangedAt: now,
            regionalPricingEligibleAt: eligibleAt,
            countryChangeAllowedAt: allowedAt,
          },
        });
        const email = await tx.regionChangeEmail.create({
          data: { userId, previousCountry: existing.country, newCountry: requestedCountry! },
        });
        return { updated, emailId: email.id };
      });
      user = result.updated;
      regionChangeEmailId = result.emailId;
      regionChange = { changed: true, previousCountry: existing.country, country: requestedCountry!, regionalPricingEligibleAt: eligibleAt, countryChangeAllowedAt: allowedAt };
    } else {
      user = await userRepository.update(userId, {
        ...data,
        ...(requestedCountry && !existing.country ? { country: requestedCountry, pricingCountry: requestedCountry } : {}),
      });
    }

    if (regionChangeEmailId) {
      try {
        const eligibleAt = user.regionalPricingEligibleAt?.toISOString() || "in six months";
        const allowedAt = user.countryChangeAllowedAt?.toISOString() || "in twelve months";
        const displayName = user.displayName || user.username;
        await mailService.send({
          to: user.email,
          subject: "Your MAX region preference has been updated",
          text: `Hello ${displayName},\n\nYou recently changed the country or region associated with your MAX account.\n\nYour country preference has been successfully updated.\nPrevious country: ${existing.country}\nNew country: ${requestedCountry}\n\nHowever, changes to your regional pricing eligibility do not take effect immediately.\n\nHOW REGIONAL PRICING WORKS\nMAX uses regional pricing to make subscriptions more accessible by adjusting prices according to purchasing power and supported payment options in different countries.\n\n1. SIX-MONTH REGIONAL ELIGIBILITY PERIOD\nFor your new region to become eligible for regional pricing across the MAX Ecosystem, you may need to remain in the same region for the next six months. During this period, your existing regional pricing eligibility remains unchanged. Your new region's eligibility date is ${eligibleAt}.\n\n2. TWELVE-MONTH COUNTRY-CHANGE COOLDOWN\nAfter changing your country, you must wait 12 months before making another country change. Your next eligible change date is ${allowedAt}.\n\n3. SUBSCRIPTIONS AND EXISTING PAYMENTS\nChanging your country preference does not automatically change your current subscription price or payment method. Existing subscriptions continue under their current pricing arrangements unless you choose an eligible plan change.\n\n4. ACROSS THE MAX ECOSYSTEM\nRegional pricing eligibility is intended to apply consistently across supported MAX services, including MAX AI and other MAX Ecosystem products.\n\n5. KEEPING YOUR ACCOUNT INFORMATION ACCURATE\nPlease ensure your selected country reflects your actual region. Additional location-verification and security checks may be introduced to protect the fairness of regional pricing. The eligibility period alone does not verify physical residency.\n\nIf you did not make this change, secure your account and contact MAX Support.\n\nThank you for being part of the MAX Ecosystem.\n\nThe MAX Team\nThe Tron Forge Limited`,
        });
        await prisma.regionChangeEmail.update({ where: { id: regionChangeEmailId }, data: { status: "SENT", sentAt: new Date(), lastError: null } });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Email delivery failed";
        await prisma.regionChangeEmail.update({ where: { id: regionChangeEmailId }, data: { status: "FAILED", lastError: message.slice(0, 1000) } }).catch(() => undefined);
        logger.error("Region-change email delivery failed", { userId, error });
      }
    }

    await auditService.record("PROFILE_UPDATED", {
      userId,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      metadata: data,
    });

    return { user, regionChange };
  },

  async getAIProfile(userId: string) {
    let profile = await prisma.aIProfile.findUnique({
      where: { userId },
    });

    if (!profile) {
      profile = await prisma.aIProfile.create({
        data: { userId },
      });
    }

    return profile;
  },

  async updateAIProfile(
    userId: string,
    data: {
      interests?: string[];
      preferences?: Record<string, unknown>;
      languages?: string[];
      connectedServices?: string[];
    }
  ) {
    // Interest-profile consent is controlled only by the dedicated,
    // audited consent endpoint. A general preferences update must never
    // grant, revoke, or accidentally erase that consent.
    const existing = await prisma.aIProfile.findUnique({
      where: { userId },
      select: { preferences: true }
    });
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      value !== null && typeof value === "object" && !Array.isArray(value);
    const deepMerge = (base: Record<string, unknown>, incoming: Record<string, unknown>): Record<string, unknown> => {
      const merged: Record<string, unknown> = { ...base };
      for (const [key, value] of Object.entries(incoming)) {
        merged[key] = isRecord(value) && isRecord(base[key])
          ? deepMerge(base[key] as Record<string, unknown>, value)
          : value;
      }
      return merged;
    };
    let preferences: Record<string, unknown> | undefined;
    if (data.preferences !== undefined) {
      const existingPreferences = isRecord(existing?.preferences) ? existing.preferences : {};
      const incomingPreferences = isRecord(data.preferences) ? data.preferences : {};
      preferences = deepMerge(existingPreferences, incomingPreferences);
      const existingPersonalization = isRecord(existingPreferences.personalization)
        ? existingPreferences.personalization
        : {};
      const mergedPersonalization: Record<string, unknown> = isRecord(preferences.personalization)
        ? { ...preferences.personalization }
        : {};
      if (Object.prototype.hasOwnProperty.call(existingPersonalization, "interestProfile")) {
        mergedPersonalization.interestProfile = existingPersonalization.interestProfile;
      } else {
        // Do not allow the general AI profile endpoint to forge consent.
        delete mergedPersonalization.interestProfile;
      }
      if (Object.keys(mergedPersonalization).length) preferences.personalization = mergedPersonalization;
      else delete preferences.personalization;
    }

    return prisma.aIProfile.upsert({
      where: { userId },
      create: {
        userId,
        interests: data.interests as Prisma.InputJsonValue | undefined,
        preferences: preferences as Prisma.InputJsonValue | undefined,
        languages: data.languages as Prisma.InputJsonValue | undefined,
        connectedServices: data.connectedServices as Prisma.InputJsonValue | undefined,
      },
      update: {
        interests: data.interests as Prisma.InputJsonValue | undefined,
        preferences: preferences as Prisma.InputJsonValue | undefined,
        languages: data.languages as Prisma.InputJsonValue | undefined,
        connectedServices: data.connectedServices as Prisma.InputJsonValue | undefined,
      },
    });
  },
};
