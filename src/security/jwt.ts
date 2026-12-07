import jwt, { SignOptions, VerifyOptions } from "jsonwebtoken";
import { env } from "../config/env";

export interface AccessTokenPayload { sub: string; username: string; tier: string; displayName?: string | null; language?: string | null; timezone?: string | null; sessionId: string; type: "access"; }
export interface RefreshTokenPayload { sub: string; sessionId: string; rememberMe: boolean; type: "refresh"; }

const signOptionsBase = { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE, algorithm: "HS256" as const };
const verifyOptionsBase: VerifyOptions = { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE, algorithms: ["HS256"] };

function hasNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function assertAccessPayload(payload: Record<string, unknown>): asserts payload is unknown as AccessTokenPayload {
  if (!hasNonEmptyString(payload.sub) || !hasNonEmptyString(payload.username) ||
      !hasNonEmptyString(payload.tier) || !hasNonEmptyString(payload.sessionId) ||
      payload.type !== "access" ||
      (payload.displayName !== undefined && payload.displayName !== null && typeof payload.displayName !== "string") ||
      (payload.language !== undefined && payload.language !== null && typeof payload.language !== "string") ||
      (payload.timezone !== undefined && payload.timezone !== null && typeof payload.timezone !== "string")) {
    throw new Error("Invalid access token claims");
  }
}

function assertRefreshPayload(payload: Record<string, unknown>): asserts payload is unknown as RefreshTokenPayload {
  if (!hasNonEmptyString(payload.sub) || !hasNonEmptyString(payload.sessionId) ||
      typeof payload.rememberMe !== "boolean" || payload.type !== "refresh") {
    throw new Error("Invalid refresh token claims");
  }
}

export function signAccessToken(payload: Omit<AccessTokenPayload, "type">): string {
  return jwt.sign({ ...payload, type: "access" }, env.JWT_ACCESS_SECRET, { ...signOptionsBase, expiresIn: env.JWT_ACCESS_EXPIRES_IN } as SignOptions);
}

export function signRefreshToken(payload: Omit<RefreshTokenPayload, "type">): string {
  return jwt.sign({ ...payload, type: "refresh" }, env.JWT_REFRESH_SECRET, { ...signOptionsBase, expiresIn: `${env.SESSION_ABSOLUTE_TIMEOUT_DAYS}d` } as SignOptions);
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, verifyOptionsBase);
  if (typeof decoded === "string" || !decoded || typeof decoded !== "object") throw new Error("Invalid access token");
  assertAccessPayload(decoded as Record<string, unknown>);
  return decoded as AccessTokenPayload;
}

export function verifyRefreshToken(token: string): RefreshTokenPayload {
  const decoded = jwt.verify(token, env.JWT_REFRESH_SECRET, verifyOptionsBase);
  if (typeof decoded === "string" || !decoded || typeof decoded !== "object") throw new Error("Invalid refresh token");
  assertRefreshPayload(decoded as Record<string, unknown>);
  return decoded as RefreshTokenPayload;
}

export function decodeToken(token: string) { return jwt.decode(token); }
