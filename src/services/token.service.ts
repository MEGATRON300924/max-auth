import { randomUUID } from "crypto";
import { prisma } from "../database/prisma";
import { signAccessToken, signRefreshToken, verifyRefreshToken } from "../security/jwt";
import { hashToken } from "../security/tokens";
import { sessionRepository } from "../repositories/session.repository";
import { userRepository } from "../repositories/user.repository";
import { env } from "../config/env";
import { AppError } from "../utils/AppError";
import { User } from "@prisma/client";
import { calculateIdleExpiry, wasRotatedRecently } from "../security/sessionPolicy";

function refreshExpiryDate(absoluteExpiresAt: Date): Date {
  return calculateIdleExpiry(new Date(), absoluteExpiresAt, env.SESSION_IDLE_TIMEOUT_DAYS);
}
export const tokenService = {
  async issueTokenPair(user: Pick<User, "id" | "username" | "subscriptionTier" | "displayName" | "language" | "timezone">, ctx: { deviceId?: string; ipAddress?: string; userAgent?: string; rememberMe?: boolean; familyId?: string; absoluteExpiresAt?: Date }) {
    const sessionId = randomUUID();
    const familyId = ctx.familyId ?? sessionId;
    const absoluteExpiresAt = ctx.absoluteExpiresAt ?? new Date(Date.now() + env.SESSION_ABSOLUTE_TIMEOUT_DAYS * 24 * 60 * 60 * 1000);
    const rememberMe = ctx.rememberMe !== false;
    const accessToken = signAccessToken({ sub: user.id, username: user.username, tier: user.subscriptionTier, displayName: user.displayName, language: user.language, timezone: user.timezone, sessionId });
    const refreshToken = signRefreshToken({ sub: user.id, sessionId, rememberMe });
    await sessionRepository.create({ id: sessionId, user: { connect: { id: user.id } }, device: ctx.deviceId ? { connect: { id: ctx.deviceId } } : undefined, refreshTokenHash: hashToken(refreshToken), userAgent: ctx.userAgent, ipAddress: ctx.ipAddress, familyId, absoluteExpiresAt, expiresAt: refreshExpiryDate(absoluteExpiresAt) });
    return { accessToken, refreshToken, sessionId, rememberMe };
  },
  async rotateRefreshToken(rawRefreshToken: string, ctx: { ipAddress?: string; userAgent?: string }) {
    let payload;
    try { payload = verifyRefreshToken(rawRefreshToken); } catch { throw AppError.unauthorized("Invalid or expired refresh token"); }
    const tokenHash = hashToken(rawRefreshToken);
    const session = await sessionRepository.findByRefreshTokenHash(tokenHash);
    if (!session || session.expiresAt < new Date() || session.absoluteExpiresAt < new Date()) throw AppError.unauthorized("Session is no longer valid", "SESSION_EXPIRED");
    if (session.isRevoked) {
      // Separate a legitimate concurrent refresh from a delayed replay. MAX
      // products share the host-only refresh cookie across origins, so requests
      // from different tabs/apps cannot share an in-memory refresh promise.
      // A just-rotated token is rejected without destroying the account's
      // other sessions; the caller can retry with the cookie set by the winner.
      const rotatedRecently = wasRotatedRecently(session.revokedAt, new Date());
      if (rotatedRecently) {
        throw AppError.conflict(
          "This refresh token was just rotated by another request. Retry with the updated session cookie.",
          "REFRESH_TOKEN_ROTATED",
        );
      }

      // Reuse outside the short concurrency window remains a security event.
      await sessionRepository.revokeAllForFamily(session.familyId);
      throw AppError.unauthorized("Refresh token reuse detected", "REFRESH_TOKEN_REUSE");
    }
    if (session.userId !== payload.sub || session.id !== payload.sessionId) throw AppError.unauthorized("Token/session mismatch");
    const revoked = await sessionRepository.revokeIfActive(session.id);
    if (revoked.count !== 1) {
      // Another request may have won the conditional revoke after our initial
      // read. Re-read the row and apply the same short concurrent-rotation rule.
      const latestSession = await sessionRepository.findById(session.id);
      const rotatedRecently = wasRotatedRecently(latestSession?.revokedAt, new Date());
      if (rotatedRecently) {
        throw AppError.conflict(
          "This refresh token was just rotated by another request. Retry with the updated session cookie.",
          "REFRESH_TOKEN_ROTATED",
        );
      }

      await sessionRepository.revokeAllForFamily(latestSession?.familyId ?? session.familyId);
      throw AppError.unauthorized("Refresh token reuse detected", "REFRESH_TOKEN_REUSE");
    }
    const user = await userRepository.findById(session.userId);
    if (!user || user.status !== "ACTIVE") throw AppError.unauthorized("Account is not active");
    if (user.parentalApprovalGraceUntil && user.parentalApprovalGraceUntil <= new Date()) {
      const now = new Date();
      await prisma.$transaction([
        prisma.user.updateMany({ where: { id: user.id, status: "ACTIVE", parentalApprovalGraceUntil: { lte: now } }, data: { status: "DEACTIVATED", parentalApprovalGraceUntil: null } }),
        prisma.session.updateMany({ where: { userId: user.id, isRevoked: false }, data: { isRevoked: true, revokedAt: now } }),
        prisma.oAuthAccessToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: now } }),
        prisma.oAuthRefreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: now } }),
      ]);
      throw AppError.forbidden("The seven-day parental approval period has ended. Ask your parent or guardian to contact MAX Support.", "PARENTAL_APPROVAL_EXPIRED");
    }
    return this.issueTokenPair(user, { deviceId: session.deviceId ?? undefined, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, rememberMe: payload.rememberMe, familyId: session.familyId, absoluteExpiresAt: session.absoluteExpiresAt });
  },
  async revokeByRawRefreshToken(rawRefreshToken: string) { const tokenHash = hashToken(rawRefreshToken); const session = await sessionRepository.findByRefreshTokenHash(tokenHash); if (session && !session.isRevoked) await sessionRepository.revoke(session.id); },
  refreshCookieMaxAgeMs(): number { return env.SESSION_IDLE_TIMEOUT_DAYS * 24 * 60 * 60 * 1000; },
};
