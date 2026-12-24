import { NextFunction, Request, Response } from "express";
import { authenticate } from "./authenticate";
import { oauthService } from "../services/oauth.service";
import { AppError } from "../utils/AppError";

// Only the MAX Webchat OAuth client may access this sensitive, optional profile.
// Native MAX Auth session JWTs continue through the normal first-party auth path.
const MAX_CHAT_CLIENT_ID = "max_client_OHnbfpb_bEfwe1z9";

const MAX_CHAT_ORIGIN = "https://chat.max-ai.name.ng";

function browserOAuthCookie(req: Request): string {
  if (req.header("origin") !== MAX_CHAT_ORIGIN) return "";
  const header = req.headers.cookie || "";
  const cookieName = "__Secure-max_chat_access";
  const item = header.split(";").map(part => part.trim()).find(part => part.startsWith(cookieName + "="));
  if (!item) return "";
  try { return decodeURIComponent(item.slice(cookieName.length + 1)); } catch { return ""; }
}

export async function authenticateReligionPreference(req: Request, res: Response, next: NextFunction) {
  const header = req.header("authorization");
  const bearerToken = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const cookieToken = !bearerToken ? browserOAuthCookie(req) : "";
  const token = bearerToken || cookieToken;
  if (!token) return next(AppError.unauthorized("A valid MAX Account session is required", "AUTH_REQUIRED"));
  // Native MAX Auth sessions retain the existing JWT validation path.
  if (bearerToken && token.split(".").length === 3) return authenticate(req, res, next);

  try {
    const oauth = await oauthService.introspect(token);
    if (!oauth.active || !oauth.user) return next(AppError.unauthorized("Invalid or expired access token", "INVALID_OAUTH_TOKEN"));
    if (oauth.client_id !== MAX_CHAT_CLIENT_ID) {
      return next(AppError.forbidden("Religion preferences are only available to the authenticated MAX Chat client.", "RELIGION_PREFERENCE_CLIENT_FORBIDDEN"));
    }
    const canRead = oauth.scopes.includes("profile") || oauth.scopes.includes("profile:read") || oauth.scopes.includes("profile:write");
    const canWrite = oauth.scopes.includes("profile:write");
    if (req.method === "GET" && !canRead) {
      return next(AppError.forbidden("Reading religion preferences requires profile access.", "INSUFFICIENT_SCOPE"));
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase()) && !canWrite) {
      return next(AppError.forbidden("Updating religion preferences requires profile:write permission. Reconnect MAX Chat and approve this permission.", "INSUFFICIENT_SCOPE"));
    }
    res.setHeader("Cache-Control", "no-store");
    req.user = {
      sub: oauth.user.id,
      username: oauth.user.username || "max-user",
      tier: "FREE",
      displayName: oauth.user.displayName,
      sessionId: "oauth:" + oauth.client_id,
      type: "access"
    };
    return next();
  } catch (error) {
    return next(error);
  }
}
