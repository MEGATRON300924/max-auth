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

export async function authenticateAdminSession(
  req: Request,
  _res: Response,
  next: NextFunction
) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    return next(AppError.unauthorized("Missing or malformed access token"));
  }

  const token = header.slice("Bearer ".length).trim();
  let nativePayload;

  try {
    nativePayload = verifyAccessToken(token);
  } catch {
    nativePayload = null;
  }

  // Keep native MAX Auth JWT sessions on their existing validation path.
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

  // MAX Chat uses opaque OAuth access tokens, which cannot be decoded as JWTs.
  try {
    const result = await oauthService.introspect(token);
    if (!result.active || result.client_id !== MAX_CHAT_CLIENT_ID) {
      return next(AppError.unauthorized("Invalid or expired access token"));
    }
    req.user = {
      sub: result.user.id,
      username: result.user.username,
      tier: result.user.subscriptionTier,
      displayName: result.user.displayName,
      sessionId: `oauth:${result.client_id}`,
      type: "access",
    };
    return next();
  } catch (error) {
    return next(error instanceof AppError ? error : AppError.unauthorized("Invalid or expired access token"));
  }
}
