import { NextFunction, Request, Response } from "express";
import { verifyAccessToken } from "../security/jwt";
import { AppError } from "../utils/AppError";
import { sessionRepository } from "../repositories/session.repository";
import { isNativeSessionValid } from "../security/sessionValidation";
import { oauthService } from "../services/oauth.service";
import { env } from "../config/env";

/**
 * Requires a valid Bearer access token in the Authorization header.
 * Populates req.user with the decoded token payload.
 */
export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction
) {
  const header = req.headers.authorization;

  if (!header || !header.startsWith("Bearer ")) {
    return next(AppError.unauthorized("Missing or malformed access token"));
  }

  const token = header.slice("Bearer ".length).trim();

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch {
    return next(AppError.unauthorized("Invalid or expired access token"));
  }

  try {
    const session = await sessionRepository.findById(payload.sessionId);
    if (!isNativeSessionValid(session, payload.sub)) {
      return next(AppError.unauthorized("Session is no longer valid", "SESSION_REVOKED"));
    }
    void sessionRepository.touchActivity(session!.id, session!.absoluteExpiresAt).catch(() => undefined);
    req.user = payload;
    return next();
  } catch (error) {
    // Preserve database/infrastructure errors; do not misreport them as bad credentials.
    return next(error);
  }
}

/** Attaches req.user if a valid token is present, but does not require it. */
export function optionalAuthenticate(
  req: Request,
  _res: Response,
  next: NextFunction
) {
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) {
    try {
      req.user = verifyAccessToken(header.slice("Bearer ".length).trim());
    } catch {
      // ignore invalid token in optional mode
    }
  }
  next();
}


/**
 * Browser-only OAuth session middleware for the organisation APIs.
 * Native clients continue to use the existing first-party bearer session.
 */
export async function authenticateBrowserOAuth(
  req: Request,
  _res: Response,
  next: NextFunction
) {
  const header = req.headers.authorization;
  const bearerToken = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const cookieHeader = req.headers.cookie || "";
  const cookieName = "__Secure-max_schools_access";
  const cookie = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(cookieName + "="));
  let cookieToken = "";
  try { cookieToken = cookie ? decodeURIComponent(cookie.slice(cookieName.length + 1)) : ""; } catch { cookieToken = ""; }
  const token = bearerToken || cookieToken;
  if (!token) return next(AppError.unauthorized("A MAX browser session is required", "AUTH_REQUIRED"));

  const usingCookieSession = !bearerToken && Boolean(cookieToken);
  if (usingCookieSession && !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase())) {
    const origin = req.header("origin") || "";
    const trustedOrigins = ["https://schools.max-ai.name.ng", "https://teachers.max-ai.name.ng"];
    if (!trustedOrigins.includes(origin)) {
      return next(AppError.forbidden("This browser request did not originate from an approved MAX application", "CSRF_ORIGIN_REJECTED"));
    }
  }

  // Keep older Schools releases working during the staged rollout. First-party
  // JWTs retain the native session check; legacy OAuth bearer tokens are
  // introspected and restricted to the official MAX Schools client.
  if (bearerToken && token.split(".").length === 3) return authenticate(req, _res, next);

  try {
    const result = await oauthService.introspect(token);
    if (!result.active || !result.user || result.client_id !== "max_client_vA5p1zFbyNHuilFx") {
      return next(AppError.unauthorized("The MAX browser session is invalid or expired", "INVALID_TOKEN"));
    }
    req.user = {
      sub: result.user.id,
      username: result.user.username || "max-user",
      tier: result.user.subscriptionTier || "Free",
      displayName: result.user.displayName,
      sessionId: `oauth:${result.client_id}`,
      type: "access"
    };
    return next();
  } catch (error) {
    return next(error);
  }
}
