import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
  AuthenticatorTransportFuture,
} from "@simplewebauthn/server";
import { prisma } from "../database/prisma";
import { env } from "../config/env";
import { AppError } from "../utils/AppError";
import { auditService } from "./audit.service";
import { deviceService } from "./device.service";
import { tokenService } from "./token.service";
import { mfaService } from "./mfa.service";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const rpName = "MAX Account";
const rpID = env.WEBAUTHN_RP_ID;
const origin = env.WEBAUTHN_ORIGIN;

function ensureConfigured() {
  if (!rpID || !origin || (!origin.startsWith("https://") && !(env.NODE_ENV !== "production" && origin.startsWith("http://localhost")))) {
    throw new Error("WebAuthn requires WEBAUTHN_RP_ID and an HTTPS WEBAUTHN_ORIGIN.");
  }
}

async function saveChallenge(challenge: string, userId: string | null, purpose: "REGISTRATION" | "AUTHENTICATION") {
  await prisma.webAuthnChallenge.deleteMany({ where: { OR: [{ expiresAt: { lte: new Date() } }, { usedAt: { not: null } }] } });
  await prisma.webAuthnChallenge.create({
    data: { challenge, userId, purpose, expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) },
  });
}

async function consumeChallenge(challenge: string, purpose: "REGISTRATION" | "AUTHENTICATION", userId?: string) {
  const now = new Date();
  const consumed = await prisma.webAuthnChallenge.updateMany({
    where: { challenge, purpose, usedAt: null, expiresAt: { gt: now }, ...(userId ? { userId } : {}) },
    data: { usedAt: now },
  });
  if (consumed.count !== 1) throw AppError.badRequest("The passkey challenge has expired or was already used.", "INVALID_PASSKEY_CHALLENGE");
}

export const passkeyService = {
  async list(userId: string) {
    const passkeys = await prisma.passkey.findMany({
      where: { userId },
      select: { id: true, deviceLabel: true, transports: true, createdAt: true, lastUsedAt: true },
      orderBy: { createdAt: "desc" },
    });
    return passkeys.map((item) => ({ ...item, transports: item.transports ? item.transports.split(",") : [] }));
  },

  async registrationOptions(userId: string) {
    ensureConfigured();
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.status !== "ACTIVE") throw AppError.forbidden("Your MAX Account is not eligible to register a passkey.", "ACCOUNT_NOT_ACTIVE");
    if (user.verificationStatus !== "VERIFIED") throw AppError.forbidden("Verify your email before adding a passkey.", "EMAIL_NOT_VERIFIED");
    const existing = await prisma.passkey.findMany({ where: { userId }, select: { credentialId: true } });
    const options = await generateRegistrationOptions({
      rpName, rpID, userID: new Uint8Array(Buffer.from(user.id.replace(/-/g, ""), "hex")),
      userName: user.email, userDisplayName: user.displayName || user.fullName || user.username,
      attestationType: "none", authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      excludeCredentials: existing.map((item) => ({ id: item.credentialId, type: "public-key" as const })),
      timeout: 60000,
    });
    await saveChallenge(options.challenge, userId, "REGISTRATION");
    return options;
  },

  async verifyRegistration(userId: string, response: RegistrationResponseJSON, label?: string) {
    ensureConfigured();
    const expectedChallenge = await prisma.webAuthnChallenge.findFirst({
      where: { userId, purpose: "REGISTRATION", usedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
    });
    if (!expectedChallenge) throw AppError.badRequest("No active passkey registration was found. Start again.", "PASSKEY_CHALLENGE_NOT_FOUND");
    const verification = await verifyRegistrationResponse({
      response, expectedChallenge: expectedChallenge.challenge, expectedOrigin: origin, expectedRPID: rpID,
      requireUserVerification: true,
    });
    if (!verification.verified || !verification.registrationInfo) throw AppError.badRequest("Passkey registration could not be verified.", "PASSKEY_REGISTRATION_FAILED");
    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    await consumeChallenge(expectedChallenge.challenge, "REGISTRATION", userId);
    await prisma.passkey.create({
      data: {
        userId, credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString("base64url"),
        counter: BigInt(credential.counter),
        deviceLabel: label?.trim().slice(0, 80) || (credentialBackedUp ? "Synced passkey" : credentialDeviceType),
        transports: response.response.transports?.join(",") || null,
      },
    });
    await auditService.record("ADMIN_ACTION", { userId, metadata: { action: "PASSKEY_REGISTERED", credentialId: credential.id.slice(0, 12) } });
    return { verified: true };
  },

  async authenticationOptions(identifier: string) {
    ensureConfigured();
    const normalized = identifier.trim().toLowerCase();
    const user = await prisma.user.findFirst({
      where: { OR: [{ email: normalized }, { username: normalized }] },
      select: { id: true, status: true },
    });
    if (!user || user.status !== "ACTIVE") throw AppError.unauthorized("No eligible MAX Account passkeys were found.", "PASSKEY_NOT_AVAILABLE");
    const credentials = await prisma.passkey.findMany({ where: { userId: user.id } });
    if (!credentials.length) throw AppError.unauthorized("No passkeys are registered for this MAX Account.", "PASSKEY_NOT_AVAILABLE");
    const options = await generateAuthenticationOptions({
      rpID, allowCredentials: credentials.map((item) => ({
        id: item.credentialId, type: "public-key" as const,
        transports: item.transports ? item.transports.split(",") as NonNullable<Parameters<typeof generateAuthenticationOptions>[0]["allowCredentials"]>[number]["transports"] : undefined,
      })),
      userVerification: "required", timeout: 60000,
    });
    await saveChallenge(options.challenge, user.id, "AUTHENTICATION");
    return options;
  },

  async verifyAuthentication(identifier: string, response: AuthenticationResponseJSON, ctx: { ipAddress?: string; userAgent?: string; clientHint?: string }, rememberMe = true, mfaCode?: string) {
    ensureConfigured();
    const normalized = identifier.trim().toLowerCase();
    const user = await prisma.user.findFirst({ where: { OR: [{ email: normalized }, { username: normalized }] } });
    if (!user || user.status !== "ACTIVE") throw AppError.unauthorized("Passkey sign-in failed.", "INVALID_PASSKEY");
    const passkey = await prisma.passkey.findUnique({ where: { credentialId: response.id } });
    if (!passkey || passkey.userId !== user.id) throw AppError.unauthorized("Passkey sign-in failed.", "INVALID_PASSKEY");
    const challenge = await prisma.webAuthnChallenge.findFirst({
      where: { userId: user.id, purpose: "AUTHENTICATION", usedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
    });
    if (!challenge) throw AppError.badRequest("The passkey challenge has expired. Try again.", "INVALID_PASSKEY_CHALLENGE");
    const verification = await verifyAuthenticationResponse({
      response, expectedChallenge: challenge.challenge, expectedOrigin: origin, expectedRPID: rpID,
      credential: {
        id: passkey.credentialId, publicKey: Buffer.from(passkey.publicKey, "base64url"),
        counter: Number(passkey.counter),
        transports: passkey.transports ? passkey.transports.split(",") as AuthenticatorTransportFuture[] : undefined,
      },
      requireUserVerification: true,
    });
    if (!verification.verified) throw AppError.unauthorized("Passkey sign-in failed.", "INVALID_PASSKEY");
    await mfaService.verifyLoginFactor(user.id, mfaCode);
    await consumeChallenge(challenge.challenge, "AUTHENTICATION", user.id);
    await prisma.passkey.update({ where: { id: passkey.id }, data: { counter: BigInt(verification.authenticationInfo.newCounter), lastUsedAt: new Date() } });
    const device = await deviceService.identifyOrCreateDevice(user.id, ctx, ctx.clientHint);
    const tokens = await tokenService.issueTokenPair(user, { deviceId: device.id, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, rememberMe });
    await auditService.recordLogin({ userId: user.id, success: true, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent });
    await auditService.record("LOGIN_SUCCESS", { userId: user.id, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, metadata: { method: "PASSKEY" } });
    return { user, ...tokens };
  },

  async remove(userId: string, passkeyId: string) {
    const passkey = await prisma.passkey.findFirst({ where: { id: passkeyId, userId } });
    if (!passkey) throw AppError.notFound("Passkey not found.");
    await prisma.passkey.delete({ where: { id: passkey.id } });
    await auditService.record("ADMIN_ACTION", { userId, metadata: { action: "PASSKEY_REVOKED", credentialId: passkey.credentialId.slice(0, 12) } });
    return { message: "Passkey removed." };
  },
};