import jwt, { SignOptions, VerifyOptions } from "jsonwebtoken";
import { env } from "../config/env";

export interface AccessTokenPayload { sub: string; username: string; tier: string; displayName?: string | null; language?: string | null; timezone?: string | null; sessionId: string; type: "access"; }
export interface RefreshTokenPayload { sub: string; sessionId: string; rememberMe: boolean; type: "refresh"; }

// Native MAX Auth session tokens remain HS256 during the compatibility migration.
// OAuth access tokens remain opaque and are validated through OAuth introspection.
const signOptionsBase = { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE, algorithm: "HS256" as const };
const verifyOptionsBase: VerifyOptions = {
  issuer: env.JWT_ISSUER,
  audience: env.JWT_AUDIENCE,
  algorithms: ["HS256"],
};

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function signAccessToken(payload: Omit<AccessTokenPayload, "type">): string {
  return jwt.sign({ ...payload, type: "access" }, env.JWT_ACCESS_SECRET, { ...signOptionsBase, expiresIn: env.JWT_ACCESS_EXPIRES_IN } as SignOptions);
}

export function signRefreshToken(payload: Omit<RefreshTokenPayload, "type">): string {
  return jwt.sign({ ...payload, type: "refresh" }, env.JWT_REFRESH_SECRET, { ...signOptionsBase, expiresIn: `${env.SESSION_ABSOLUTE_TIMEOUT_DAYS}d` } as SignOptions);
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, verifyOptionsBase);
  if (typeof decoded === "string") throw new Error("Invalid access token");
  const payload = decoded as unknown as AccessTokenPayload;
  if (
    payload.type !== "access" ||
    !isNonEmptyString(payload.sub) ||
    !isNonEmptyString(payload.username) ||
    !isNonEmptyString(payload.tier) ||
    !isNonEmptyString(payload.sessionId)
  ) {
    throw new Error("Invalid access token");
  }
  return payload;
}

export function verifyRefreshToken(token: string): RefreshTokenPayload {
  const decoded = jwt.verify(token, env.JWT_REFRESH_SECRET, verifyOptionsBase);
  if (typeof decoded === "string") throw new Error("Invalid refresh token");
  const payload = decoded as unknown as RefreshTokenPayload;
  if (
    payload.type !== "refresh" ||
    !isNonEmptyString(payload.sub) ||
    !isNonEmptyString(payload.sessionId) ||
    typeof payload.rememberMe !== "boolean"
  ) {
    throw new Error("Invalid refresh token");
  }
  return payload;
}

export function decodeToken(token: string) { return jwt.decode(token); }
