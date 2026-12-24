import { NextFunction, Request, Response } from "express";
import { verifyAccessToken } from "../security/jwt";
import { sessionRepository } from "../repositories/session.repository";
import { isNativeSessionValid } from "../security/sessionValidation";
import { oauthService } from "../services/oauth.service";
import { AppError } from "../utils/AppError";

// The MAX Chat first-party client uses opaque OAuth access tokens. Admin
// routes historically accepted only native MAX Auth JWTs, so valid MAX Chat
// sessions were incorrectly reported as "Invalid or expired access token".
const MAX_CHAT_CLIENT_ID = "max_client_OHnbfpb_bEfwe1z9";

function browserOAuthCookie(req: Request): string {
  if (req.header("origin") !== "https://chat.max-ai.name.ng") return "";
  const header = req.headers.cookie || "";
  const cookieName = "__Secure-max_chat_access";
  const item = header.split(";").map(part => part.trim()).find(part => part.startsWith(cookieName + "="));
  if (!item) return "";
  try { return decodeURIComponent(item.slice(cookieName.length + 1)); } catch { return ""; }
}

export async function authenticateAdminSession(
  req: Request,
  _res: Response,
  next: NextFunction
) {
  const header = req.headers.authorization;
  const bearerToken = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const cookieToken = !bearerToken ? browserOAuthCookie(req) : "";
  const token = bearerToken || cookieToken;
  if (!token) return next(AppError.unauthorized("A valid MAX Account session is required", "AUTH_REQUIRED"));

  // Cookie-authenticated admin mutations are accepted only from the official
  // MAX Chat origin. Native and explicit bearer clients retain their current flow.
  if (cookieToken && !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase()) &&
      req.header("origin") !== "https://chat.max-ai.name.ng") {
    return next(AppError.forbidden("This browser request did not originate from MAX Chat", "CSRF_ORIGIN_REJECTED"));
  }

  let nativePayload;
  try { nativePayload = bearerToken ? verifyAccessToken(token) : null; }
  catch { nativePayload = null; }

  if (nativePayload) {
    try {
      const session = await sessionRepository.findById(nativePayload.sessionId);
      if (!isNativeSessionValid(session, nativePayload.sub)) {
        return next(AppError.unauthorized("Session is no longer valid", "SESSION_REVOKED"));
      }
      void sessionRepository.touchActivity(session!.id, session!.absoluteExpiresAt).catch(() => undefined);
      req.user = nativePayload;
      return next();
    } catch (error) {
      return next(error);
    }
  }

  try {
    const result = await oauthService.introspect(token);
    if (!result.active || !result.user || result.client_id !== MAX_CHAT_CLIENT_ID) {
      return next(AppError.unauthorized("Invalid or expired access token"));
    }
    req.user = {
      sub: result.user.id,
      username: result.user.username || "max-user",
      tier: result.user.subscriptionTier || "FREE",
      displayName: result.user.displayName,
      sessionId: "oauth:" + result.client_id,
      type: "access",
    };
    return next();
  } catch (error) {
    return next(error instanceof AppError ? error : AppError.unauthorized("Invalid or expired access token"));
  }
}
