import { NextFunction, Request, Response } from "express";
import { authenticate } from "./authenticate";
import { verifyAccessToken } from "../security/jwt";
import { oauthService } from "../services/oauth.service";
import { AppError } from "../utils/AppError";

const MAX_CHAT_CLIENT_ID = "max_client_OHnbfpb_bEfwe1z9";
const READ_SCOPE = "account:read";

function browserOAuthCookie(req: Request): string {
  const origin = req.header("origin") || "";
  const cookieName = origin === "https://chat.max-ai.name.ng"
    ? "__Secure-max_chat_access"
    : origin === "https://schools.max-ai.name.ng" || origin === "https://teachers.max-ai.name.ng"
      ? "__Secure-max_schools_access"
      : "";
  if (!cookieName) return "";
  const header = req.headers.cookie || "";
  const item = header.split(";").map((part) => part.trim()).find((part) => part.startsWith(cookieName + "="));
  if (!item) return "";
  try { return decodeURIComponent(item.slice(cookieName.length + 1)); } catch { return ""; }
}

function bearer(req: Request): string {
  const header = req.header("authorization");
  const bearerToken = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  return bearerToken || browserOAuthCookie(req);
}

async function attachOAuthUser(req: Request, token: string): Promise<AppError | null> {
  const oauth = await oauthService.introspect(token);
  if (!oauth.active || !oauth.user || !oauth.client_id || !oauth.scopes) {
    return AppError.unauthorized("Invalid or expired access token", "INVALID_TOKEN");
  }
  if (oauth.client_id !== MAX_CHAT_CLIENT_ID) {
    return AppError.forbidden("Subscription details are only available to the authenticated MAX Chat application.", "SUBSCRIPTION_CLIENT_FORBIDDEN");
  }
  if (!oauth.scopes.includes(READ_SCOPE)) {
    return AppError.forbidden("This application has not been granted permission to read your plan. Reconnect MAX Chat and approve account access.", "INSUFFICIENT_SCOPE");
  }
  req.user = {
    sub: oauth.user.id,
    username: oauth.user.username,
    tier: "FREE",
    displayName: oauth.user.displayName,
    sessionId: "oauth:" + oauth.client_id,
    type: "access"
  };
  return null;
}

export async function authenticateSubscription(req: Request, res: Response, next: NextFunction) {
  const token = bearer(req);
  if (!token) return next(AppError.unauthorized("Missing or malformed access token"));
  if (req.header("authorization") && token.split(".").length === 3) return authenticate(req, res, next);
  try {
    const failure = await attachOAuthUser(req, token);
    return failure ? next(failure) : next();
  } catch (error) {
    // Preserve infrastructure errors instead of reporting them as bad tokens.
    return next(error);
  }
}

/** Like authenticateSubscription, but anonymous or unusable tokens just continue without a user. */
export async function optionalAuthenticateSubscription(req: Request, res: Response, next: NextFunction) {
  const token = bearer(req);
  if (!token) return next();
  if (token.split(".").length === 3) {
    try { req.user = verifyAccessToken(token); } catch { /* ignore invalid token in optional mode */ }
    return next();
  }
  try { await attachOAuthUser(req, token); } catch { /* optional */ }
  return next();
}
