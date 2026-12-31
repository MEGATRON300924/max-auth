import { prisma } from "../database/prisma";
import { userRepository } from "../repositories/user.repository";
import { hashPassword, verifyPassword, isPasswordStrongEnough } from "../security/password";
import { generateOpaqueToken, hashToken } from "../security/tokens";
import { tokenService } from "./token.service";
import { deviceService } from "./device.service";
import { auditService } from "./audit.service";
import { mailService } from "./mail.service";
import { AppError } from "../utils/AppError";
import { env } from "../config/env";
import { logger } from "../utils/logger";
import { mfaService } from "./mfa.service";
import { familyService } from "./family.service";
import { isReservedSystemUsername } from "../security/reservedUsernames";
import { getCurrentAge, parseDateOfBirth } from "../utils/age";

interface RequestContext { ipAddress?: string; userAgent?: string; clientHint?: string; }
const PASSWORD_HISTORY_LIMIT = 5;

export const authService = {
  async register(input: { username: string; email: string; password: string; fullName: string; displayName: string; ageConfirmed: true; dateOfBirth: string; parentEmail?: string; country?: string; language?: string; timezone?: string; rememberMe?: boolean; oauthRequestToken?: string }, ctx: RequestContext) {
    const dateOfBirth = parseDateOfBirth(input.dateOfBirth, new Date(), input.timezone);
    if (!dateOfBirth) throw AppError.badRequest("Enter a valid date of birth that is not in the future.", "INVALID_DATE_OF_BIRTH");
    const { age, ageGroup } = getCurrentAge(dateOfBirth, new Date(), input.timezone);
    if (age < 18 && !input.parentEmail) throw AppError.badRequest("A parent or guardian email is required for accounts under 18.", "PARENTAL_EMAIL_REQUIRED");
    if (input.parentEmail && input.parentEmail.trim().toLowerCase() === input.email.trim().toLowerCase()) throw AppError.badRequest("Use a parent or guardian email address, not your own.", "INVALID_PARENT_EMAIL");
    const email = input.email.trim().toLowerCase();
    const username = input.username.trim().toLowerCase();
    if (isReservedSystemUsername(username)) throw AppError.badRequest("This username is reserved for MAX system accounts", "USERNAME_RESERVED");
    const [existingEmail, existingUsername] = await Promise.all([userRepository.findByEmail(email), userRepository.findByUsername(username)]);
    if (existingEmail) throw AppError.conflict("An account with this email already exists", "EMAIL_TAKEN");
    if (existingUsername) throw AppError.conflict("This username is already taken", "USERNAME_TAKEN");
    if (!isPasswordStrongEnough(input.password)) throw AppError.badRequest("Password does not meet strength requirements", "WEAK_PASSWORD");
    const passwordHash = await hashPassword(input.password);
    const isMinor = age < 18;
    const user = await prisma.user.create({ data: { username, email, passwordHash, fullName: input.fullName.trim(), displayName: input.displayName.trim(), dateOfBirth, status: isMinor ? "PENDING_PARENTAL_APPROVAL" : "ACTIVE", country: input.country, language: input.language, timezone: input.timezone, aiProfile: { create: {} } } });
    await prisma.passwordHistory.create({ data: { userId: user.id, passwordHash } });
    await auditService.record("REGISTER", { userId: user.id, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, metadata: { ageConfirmed: input.ageConfirmed, ageAttestationVersion: "MAX_ACCOUNT_AGE_V2", ageGroupAtRegistration: ageGroup } });
    await this.sendEmailVerification(user.id, ctx, input.oauthRequestToken);
    if (isMinor && input.parentEmail) {
      await familyService.createParentalConsentRequest({ childUserId: user.id, childName: user.displayName || user.fullName || user.username, parentEmail: input.parentEmail, ageGroup: ageGroup as "UNDER_16" | "AGE_16_17" });
    }
    const device = await deviceService.identifyOrCreateDevice(user.id, ctx, ctx.clientHint);
    const tokens = await tokenService.issueTokenPair(user, { deviceId: device.id, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, rememberMe: input.rememberMe });
    return { user, ...tokens };
  },

  async setDateOfBirth(userId: string, input: { dateOfBirth: string; ageConfirmed: true; parentEmail?: string; timezone?: string; parentalApprovalMode?: "VERIFY_NOW" | "CONTINUE_7_DAYS"; requestedProduct?: string }, ctx: RequestContext) {
    const user = await userRepository.findById(userId);
    if (!user) throw AppError.notFound("User not found");
    if (user.dateOfBirth) throw AppError.conflict("Your date of birth is already saved. Contact MAX Support if it needs correction.", "DATE_OF_BIRTH_ALREADY_SET");
    const accountTimezone = user.timezone || input.timezone || "UTC";
    const dateOfBirth = parseDateOfBirth(input.dateOfBirth, new Date(), accountTimezone);
    if (!dateOfBirth) throw AppError.badRequest("Enter a valid date of birth that is not in the future.", "INVALID_DATE_OF_BIRTH");
    const { age, ageGroup } = getCurrentAge(dateOfBirth, new Date(), accountTimezone);
    const existingConsent = await prisma.familyConsentRequest.findUnique({ where: { childUserId: userId } });
    const hasApprovedConsent = existingConsent?.status === "APPROVED";
    if (age >= 18 && existingConsent?.status === "PENDING") {
      await prisma.familyConsentRequest.updateMany({
        where: { id: existingConsent.id, status: "PENDING" },
        data: { status: "EXPIRED" },
      });
    }
    let parentalApprovalRequired = false;
    let parentalApprovalGraceUntil: Date | null = null;
    const parentalApprovalMode = input.parentalApprovalMode === "CONTINUE_7_DAYS" ? "CONTINUE_7_DAYS" : "VERIFY_NOW";
    if (age < 18 && !hasApprovedConsent) {
      if (!input.parentEmail) throw AppError.badRequest("A parent or guardian email is required for an account under 18.", "PARENTAL_EMAIL_REQUIRED");
      if (input.parentEmail.trim().toLowerCase() === user.email.toLowerCase()) throw AppError.badRequest("Use a parent or guardian email address, not your own.", "INVALID_PARENT_EMAIL");
      await familyService.createParentalConsentRequest({
        childUserId: user.id,
        childName: user.displayName || user.fullName || user.username,
        parentEmail: input.parentEmail,
        ageGroup: ageGroup as "UNDER_16" | "AGE_16_17",
        requestedProduct: input.requestedProduct,
      });
      parentalApprovalRequired = true;
      if (parentalApprovalMode === "CONTINUE_7_DAYS") {
        parentalApprovalGraceUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      }
    }
    const updated = await userRepository.update(userId, {
      dateOfBirth,
      ...(!user.timezone && input.timezone ? { timezone: input.timezone } : {}),
      parentalApprovalGraceUntil,
      ...(parentalApprovalRequired && parentalApprovalMode === "VERIFY_NOW" ? { status: "PENDING_PARENTAL_APPROVAL" as const } : {}),
      ...(!parentalApprovalRequired && user.status === "PENDING_PARENTAL_APPROVAL" ? { status: "ACTIVE" as const } : {}),
    });
    await auditService.record("PROFILE_UPDATED", {
      userId,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      metadata: { dateOfBirthAdded: true, ageGroupAtDeclaration: ageGroup, parentalApprovalRequired, parentalApprovalMode, gracePeriodDays: parentalApprovalGraceUntil ? 7 : 0 },
    });
    if (parentalApprovalRequired && parentalApprovalMode === "VERIFY_NOW") await deviceService.revokeAllSessions(userId);
    return { user: updated, parentalApprovalRequired, parentalApprovalGraceUntil, accountAccessMode: parentalApprovalRequired ? parentalApprovalMode : "NORMAL" };
  },

  async login(identifier: string, password: string, ctx: RequestContext, rememberMe = true, mfaCode?: string) {
    const user = await userRepository.findByIdentifier(identifier);
    if (!user) { await verifyPassword("$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHQ$invalidinvalidinvalidinvalid", password).catch(() => undefined); throw AppError.unauthorized("Invalid email/username or password", "INVALID_CREDENTIALS"); }
    // Verify the password before disclosing account state. Otherwise a username
    // alone can reveal whether an account is awaiting parental approval or inactive.
    const validPassword = await verifyPassword(user.passwordHash, password);
    if (!validPassword) { await auditService.recordLogin({ userId: user.id, success: false, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, reason: "invalid_password" }); await auditService.record("LOGIN_FAILED", { userId: user.id, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }); throw AppError.unauthorized("Invalid email/username or password", "INVALID_CREDENTIALS"); }
    if (user.status === "ACTIVE" && user.parentalApprovalGraceUntil && user.parentalApprovalGraceUntil <= new Date()) {
      const now = new Date();
      await prisma.$transaction([
        prisma.user.updateMany({ where: { id: user.id, status: "ACTIVE", parentalApprovalGraceUntil: { lte: now } }, data: { status: "DEACTIVATED", parentalApprovalGraceUntil: null } }),
        prisma.session.updateMany({ where: { userId: user.id, isRevoked: false }, data: { isRevoked: true, revokedAt: now } }),
        prisma.oAuthAccessToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: now } }),
        prisma.oAuthRefreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: now } }),
      ]);
      throw AppError.forbidden("The seven-day parental approval period has ended. Ask your parent or guardian to contact MAX Support.", "PARENTAL_APPROVAL_EXPIRED");
    }
    if (user.status !== "ACTIVE") { await auditService.recordLogin({ userId: user.id, success: false, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, reason: `account_${user.status.toLowerCase()}` }); if (user.status === "PENDING_PARENTAL_APPROVAL") throw AppError.forbidden("Your MAX Account is waiting for parent or guardian approval.", "PARENTAL_APPROVAL_PENDING"); throw AppError.forbidden("This account is not active", "ACCOUNT_NOT_ACTIVE"); }
    await mfaService.verifyLoginFactor(user.id, mfaCode);
    const device = await deviceService.identifyOrCreateDevice(user.id, ctx, ctx.clientHint);
    const tokens = await tokenService.issueTokenPair(user, { deviceId: device.id, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, rememberMe });
    await auditService.recordLogin({ userId: user.id, success: true, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent });
    await auditService.record("LOGIN_SUCCESS", { userId: user.id, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent });
    return { user, ...tokens };
  },

  async logout(rawRefreshToken: string | undefined, userId?: string, ctx?: RequestContext) { if (rawRefreshToken) await tokenService.revokeByRawRefreshToken(rawRefreshToken); if (userId) await auditService.record("LOGOUT", { userId, ipAddress: ctx?.ipAddress, userAgent: ctx?.userAgent }); },
  async refresh(rawRefreshToken: string, ctx: RequestContext) { const tokens = await tokenService.rotateRefreshToken(rawRefreshToken, ctx); await auditService.record("TOKEN_REFRESH", { ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }); return tokens; },
  async sendEmailVerification(userId: string, ctx: RequestContext, oauthRequestToken?: string) { const user = await userRepository.findById(userId); if (!user) throw AppError.notFound("User not found"); if (user.verificationStatus === "VERIFIED") throw AppError.badRequest("Email is already verified", "ALREADY_VERIFIED"); const rawToken = generateOpaqueToken(); const tokenHash = hashToken(rawToken); const expiresAt = new Date(Date.now() + env.EMAIL_VERIFICATION_TOKEN_TTL_HOURS * 60 * 60 * 1000); const previous = oauthRequestToken ? null : await prisma.verificationToken.findFirst({ where: { userId, purpose: "EMAIL_VERIFICATION", usedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" }, select: { oauthRequestToken: true } }); const continuationToken = oauthRequestToken ?? previous?.oauthRequestToken ?? null; await prisma.verificationToken.deleteMany({ where: { userId, purpose: "EMAIL_VERIFICATION", usedAt: null } }); await prisma.verificationToken.create({ data: { userId, tokenHash, purpose: "EMAIL_VERIFICATION", expiresAt, oauthRequestToken: continuationToken } }); await userRepository.update(userId, { verificationStatus: "PENDING" }); const verifyUrl = `${env.FRONTEND_URL.replace(/\/$/, "")}/verify-email?token=${encodeURIComponent(rawToken)}`; await mailService.send({ to: user.email, subject: "Verify your MAX Account", text: `Welcome to MAX! Verify your email: ${verifyUrl}\n\nThis link expires in ${env.EMAIL_VERIFICATION_TOKEN_TTL_HOURS} hours. If you did not create a MAX Account, you can ignore this email.`, html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f5f7fb;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#172033"><div style="max-width:560px;margin:0 auto;padding:36px 18px"><div style="background:#fff;border:1px solid #e4e8f0;border-radius:22px;overflow:hidden"><div style="padding:30px 32px 22px;text-align:center"><img src="https://api.max-ai.name.ng/logo.png" width="52" height="52" alt="MAX" style="display:block;margin:0 auto 16px;border-radius:14px"><p style="margin:0;color:#2563eb;font-size:12px;font-weight:700;letter-spacing:2px">MAX ACCOUNT</p><h1 style="margin:12px 0 8px;font-size:26px;line-height:1.25;color:#111827">Verify your email</h1><p style="margin:0;color:#5b6475;font-size:15px;line-height:1.7">One quick step to finish setting up your MAX Account.</p></div><div style="padding:0 32px 32px"><a href="${verifyUrl}" style="display:block;background:#2563eb;color:#fff;text-decoration:none;text-align:center;font-size:15px;font-weight:600;padding:15px 20px;border-radius:12px">Verify email address</a><p style="margin:22px 0 8px;color:#5b6475;font-size:13px;line-height:1.7">If the button does not work, copy this link into your browser:</p><p style="margin:0;overflow-wrap:anywhere;font-size:12px;line-height:1.7"><a href="${verifyUrl}" style="color:#2563eb">${verifyUrl}</a></p><p style="margin:22px 0 0;color:#7b8494;font-size:12px;line-height:1.7">This link expires in ${env.EMAIL_VERIFICATION_TOKEN_TTL_HOURS} hours. If you did not create a MAX Account, you can safely ignore this email.</p></div></div><p style="margin:18px 8px 0;text-align:center;color:#7b8494;font-size:12px">The MAX AI Ecosystem · Your account, across MAX.</p></div></body></html>` }); await auditService.record("EMAIL_VERIFICATION_SENT", { userId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }); logger.info(`Email verification sent to user ${userId}`); },
  async verifyEmail(rawToken: string, ctx: RequestContext) { const tokenHash = hashToken(rawToken); const record = await prisma.verificationToken.findUnique({ where: { tokenHash } }); if (!record || record.purpose !== "EMAIL_VERIFICATION" || record.usedAt || record.expiresAt < new Date()) throw AppError.badRequest("Invalid or expired verification token", "INVALID_TOKEN"); await prisma.$transaction(async (tx) => {
      const consumed = await tx.verificationToken.updateMany({
        where: { id: record.id, purpose: "EMAIL_VERIFICATION", usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      if (consumed.count !== 1) throw AppError.badRequest("Invalid or expired verification token", "INVALID_TOKEN");
      await tx.verificationToken.updateMany({
        where: { userId: record.userId, purpose: "EMAIL_VERIFICATION", usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.user.update({ where: { id: record.userId }, data: { verificationStatus: "VERIFIED" } });
    }); await auditService.record("EMAIL_VERIFIED", { userId: record.userId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }); return { oauthRequestToken: record.oauthRequestToken ?? null }; },
  async forgotPassword(email: string, ctx: RequestContext) { const user = await userRepository.findByEmail(email); if (!user) return; const rawToken = generateOpaqueToken(); const tokenHash = hashToken(rawToken); const expiresAt = new Date(Date.now() + env.PASSWORD_RESET_TOKEN_TTL_MINUTES * 60 * 1000); await prisma.verificationToken.deleteMany({ where: { userId: user.id, purpose: "PASSWORD_RESET", usedAt: null } }); await prisma.verificationToken.create({ data: { userId: user.id, tokenHash, purpose: "PASSWORD_RESET", expiresAt } }); const resetUrl = `${env.FRONTEND_URL}/reset-password?token=${rawToken}`; await mailService.send({ to: user.email, subject: "Reset your MAX Account password", text: `Reset your password: ${resetUrl} (expires in ${env.PASSWORD_RESET_TOKEN_TTL_MINUTES} minutes)` }); await auditService.record("PASSWORD_RESET_REQUESTED", { userId: user.id, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }); },
  async resetPassword(rawToken: string, newPassword: string, ctx: RequestContext) { const tokenHash = hashToken(rawToken); const record = await prisma.verificationToken.findUnique({ where: { tokenHash } }); if (!record || record.purpose !== "PASSWORD_RESET" || record.usedAt || record.expiresAt < new Date()) throw AppError.badRequest("Invalid or expired reset token", "INVALID_TOKEN"); if (!isPasswordStrongEnough(newPassword)) throw AppError.badRequest("Password does not meet strength requirements", "WEAK_PASSWORD"); await this.assertNotInPasswordHistory(record.userId, newPassword); const passwordHash = await hashPassword(newPassword); await prisma.$transaction(async (tx) => {
      const consumed = await tx.verificationToken.updateMany({
        where: { id: record.id, purpose: "PASSWORD_RESET", usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      if (consumed.count !== 1) throw AppError.badRequest("Invalid or expired reset token", "INVALID_TOKEN");
      await tx.verificationToken.updateMany({
        where: { userId: record.userId, purpose: "PASSWORD_RESET", usedAt: null },
        data: { usedAt: new Date() },
      });
      await tx.user.update({ where: { id: record.userId }, data: { passwordHash } });
      await tx.passwordHistory.create({ data: { userId: record.userId, passwordHash } });
      await tx.oAuthAccessToken.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.oAuthRefreshToken.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    }); await deviceService.revokeAllSessions(record.userId); await auditService.record("PASSWORD_RESET_COMPLETED", { userId: record.userId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }); },
  async changePassword(userId: string, currentPassword: string, newPassword: string, ctx: RequestContext) { const user = await userRepository.findById(userId); if (!user) throw AppError.notFound("User not found"); if (!(await verifyPassword(user.passwordHash, currentPassword))) throw AppError.unauthorized("Current password is incorrect", "INVALID_PASSWORD"); if (!isPasswordStrongEnough(newPassword)) throw AppError.badRequest("Password does not meet strength requirements", "WEAK_PASSWORD"); await this.assertNotInPasswordHistory(userId, newPassword); const passwordHash = await hashPassword(newPassword); await prisma.$transaction([prisma.user.update({ where: { id: userId }, data: { passwordHash } }), prisma.passwordHistory.create({ data: { userId, passwordHash } }), prisma.oAuthAccessToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }), prisma.oAuthRefreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } })]); await deviceService.revokeAllSessions(userId); await auditService.record("PASSWORD_CHANGED", { userId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }); },
  async assertNotInPasswordHistory(userId: string, newPassword: string) { const history = await prisma.passwordHistory.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: PASSWORD_HISTORY_LIMIT }); for (const record of history) if (await verifyPassword(record.passwordHash, newPassword)) throw AppError.badRequest(`You cannot reuse any of your last ${PASSWORD_HISTORY_LIMIT} passwords`, "PASSWORD_REUSED"); },
  async deleteAccount(userId: string, password: string, ctx: RequestContext) { const user = await userRepository.findById(userId); if (!user) throw AppError.notFound("User not found"); if (!(await verifyPassword(user.passwordHash, password))) throw AppError.unauthorized("Password is incorrect", "INVALID_PASSWORD"); await prisma.$transaction([prisma.oAuthAccessToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }), prisma.oAuthRefreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } })]); await deviceService.revokeAllSessions(userId); await userRepository.softDelete(userId); await auditService.record("ACCOUNT_DELETED", { userId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }); },
};
