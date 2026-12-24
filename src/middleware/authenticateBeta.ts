import { NextFunction, Request, Response } from "express";
import { authenticate } from "./authenticate";
import { oauthService } from "../services/oauth.service";
import { AppError } from "../utils/AppError";

const MAX_CHAT_CLIENT_ID = "max_client_OHnbfpb_bEfwe1z9";
const MAX_CHAT_ORIGIN = "https://chat.max-ai.name.ng";
const READ_SCOPE = "account:read";

function browserCookie(req: Request): string {
  if (req.header("origin") !== MAX_CHAT_ORIGIN) return "";
  const header = req.headers.cookie || "";
  const name = "__Secure-max_chat_access";
  const item = header.split(";").map(part => part.trim()).find(part => part.startsWith(name + "="));
  if (!item) return "";
  try { return decodeURIComponent(item.slice(name.length + 1)); } catch { return ""; }
}

/** Accepts native MAX Auth JWTs and the official MAX Chat OAuth browser session. */
export async function authenticateBeta(req: Request, res: Response, next: NextFunction) {
  const header = req.header("authorization");
  const bearerToken = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const cookieToken = !bearerToken ? browserCookie(req) : "";
  const token = bearerToken || cookieToken;
  if (!token) return next(AppError.unauthorized("A valid MAX Account session is required", "AUTH_REQUIRED"));

  // Native MAX Auth clients retain their normal JWT/session validation.
  if (bearerToken && token.split(".").length === 3) return authenticate(req, res, next);

  try {
    const oauth = await oauthService.introspect(token);
    if (!oauth.active || !oauth.user || !oauth.client_id || !oauth.scopes) {
      return next(AppError.unauthorized("The MAX Account session is invalid or expired", "INVALID_TOKEN"));
    }
    if (oauth.client_id !== MAX_CHAT_CLIENT_ID) {
      return next(AppError.forbidden("Beta services are only available to the authenticated MAX Chat application.", "BETA_CLIENT_FORBIDDEN"));
    }
    if (!oauth.scopes.includes(READ_SCOPE)) {
      return next(AppError.forbidden("MAX Chat needs account access to verify Beta Tester eligibility. Reconnect MAX Chat and approve account access.", "INSUFFICIENT_SCOPE"));
    }
    res.setHeader("Cache-Control", "no-store");
    req.user = {
      sub: oauth.user.id,
      username: oauth.user.username || "max-user",
      tier: oauth.user.subscriptionTier || "FREE",
      displayName: oauth.user.displayName,
      sessionId: "oauth:" + oauth.client_id,
      type: "access"
    };
    return next();
  } catch (error) {
    return next(error);
  }
}
