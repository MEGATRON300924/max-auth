import { NextFunction, Request, Response } from "express";
import { authenticate } from "./authenticate";
import { oauthService } from "../services/oauth.service";
import { AppError } from "../utils/AppError";
import { integrationEntitlementService } from "../services/integrationEntitlement.service";
import { env } from "../config/env";

function assertBrowserOrigin(req: Request): AppError | null {
  const origin = req.header("origin") || "";
  const allowed = ["https://chat.max-ai.name.ng"];
  return allowed.includes(origin) ? null : AppError.forbidden("This browser request did not originate from an approved MAX application", "CSRF_ORIGIN_REJECTED");
}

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

// OAuth access tokens issued to MAX Chat are opaque database-backed tokens,
// not first-party session JWTs. Keep native MAX Auth sessions on the existing
// JWT path and introspect OAuth tokens before exposing connected-account data.
const MAX_CHAT_CLIENT_IDS = new Set([
  "max_client_OHnbfpb_bEfwe1z9",
  env.MAX_CHAT_ANDROID_CLIENT_ID.trim()
].filter(Boolean));
const READ_SCOPE = "connected-apps:read";
const WRITE_SCOPE = "connected-apps:write";

export async function authenticateConnectedAccounts(req: Request, res: Response, next: NextFunction) {
  const header = req.header("authorization");
  const bearerToken = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const cookieToken = !bearerToken ? browserOAuthCookie(req) : "";
  const token = bearerToken || cookieToken;
  const isConnectionStart = req.method === "GET" && /\/connect$/.test(req.path);
  if (cookieToken && (isConnectionStart || !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase()))) {
    const originFailure = assertBrowserOrigin(req);
    if (originFailure) return next(originFailure);
  }

  if (!token) return next(AppError.unauthorized("Missing or malformed access token"));

  // First-party MAX Auth session JWTs retain their existing validation,
  // session-revocation checks, and account-status enforcement.
  if (bearerToken && token.split(".").length === 3) {
    return authenticate(req, res, (error) => {
      if (error) return next(error);
      res.setHeader("Cache-Control", "no-store");
      integrationEntitlementService.authorizeRequest(req.user!.sub, req.path, req.method).then(() => next()).catch(next);
    });
  }

  try {
    const oauth = await oauthService.introspect(token);
    if (!oauth.active || !oauth.user || !oauth.client_id || !oauth.scopes) {
      return next(AppError.unauthorized("Invalid or expired access token", "INVALID_TOKEN"));
    }

    // Connected-account access from the webchat is deliberately limited to
    // the official MAX Chat OAuth client. Other OAuth applications must not
    // inherit the user's linked provider credentials.
    if (!MAX_CHAT_CLIENT_IDS.has(oauth.client_id)) {
      return next(AppError.forbidden("Connected accounts are only available to the authenticated MAX Chat application.", "CONNECTED_ACCOUNT_CLIENT_FORBIDDEN"));
    }

    if (!oauth.scopes.includes(READ_SCOPE)) {
      return next(AppError.forbidden("This application has not been granted permission to access connected services.", "INSUFFICIENT_SCOPE"));
    }

    const isConnectionStart = req.method === "GET" && /\/connect$/.test(req.path);
    const isMutation = !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase());
    if ((isConnectionStart || isMutation) && !oauth.scopes.includes(WRITE_SCOPE)) {
      return next(AppError.forbidden("Managing connected services requires the connected-apps:write permission. Reconnect MAX Chat and approve this permission.", "INSUFFICIENT_SCOPE"));
    }

    req.user = {
      sub: oauth.user.id,
      username: oauth.user.username,
      tier: "FREE",
      displayName: oauth.user.displayName,
      sessionId: "oauth:" + oauth.client_id,
      type: "access"
    };
    res.setHeader("Cache-Control", "no-store");
    return integrationEntitlementService.authorizeRequest(req.user.sub, req.path, req.method).then(() => next()).catch(next);
  } catch (error) {
    return next(error);
  }
}
