import { NextFunction, Request, Response } from "express";
import { authenticate } from "./authenticate";
import { verifyAccessToken } from "../security/jwt";
import { oauthService } from "../services/oauth.service";
import { AppError } from "../utils/AppError";

function browserOAuthCookie(req: Request): string {
  const header = req.headers.cookie || "";
  const item = header.split(";").map((part) => part.trim()).find((part) => part.startsWith("__Secure-max_oauth_access="));
  if (!item) return "";
  try { return decodeURIComponent(item.slice("__Secure-max_oauth_access=".length)); } catch { return ""; }
}
function assertBrowserOrigin(req: Request): AppError | null {
  const origin = req.header("origin") || "";
  const allowed = ["https://chat.max-ai.name.ng", "https://schools.max-ai.name.ng", "https://teachers.max-ai.name.ng"];
  return allowed.includes(origin) ? null : AppError.forbidden("This browser request did not originate from an approved MAX application", "CSRF_ORIGIN_REJECTED");
}

// MAX Chat signs in with OAuth, so its access tokens are opaque and cannot be
// verified as first-party session JWTs. Read-only subscription endpoints accept
// either: native JWTs keep their existing session checks, and OAuth tokens are
// introspected and limited to the official MAX Chat client with account:read.
// Checkout and cancellation deliberately stay on first-party authentication.
const MAX_CHAT_CLIENT_ID = "max_client_OHnbfpb_bEfwe1z9";
const READ_SCOPE = "account:read";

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
