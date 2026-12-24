import { NextFunction, Request, Response } from "express";
import { authenticate } from "./authenticate";
import { oauthService } from "../services/oauth.service";
import { AppError } from "../utils/AppError";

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

/** Read-only device/session inventory for the trusted MAX Chat browser session. */
export async function authenticateDeviceRead(req: Request, res: Response, next: NextFunction) {
  const header = req.header("authorization");
  const bearerToken = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const cookieToken = !bearerToken ? browserOAuthCookie(req) : "";
  const token = bearerToken || cookieToken;
  if (!token) return next(AppError.unauthorized("A valid MAX Account session is required", "AUTH_REQUIRED"));
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase())) {
    return next(AppError.forbidden("Device changes require a first-party reauthenticated MAX Account session.", "DEVICE_STEP_UP_REQUIRED"));
  }
  if (bearerToken && token.split(".").length === 3) return authenticate(req, res, next);

  try {
    const oauth = await oauthService.introspect(token);
    if (!oauth.active || !oauth.user || oauth.client_id !== MAX_CHAT_CLIENT_ID) {
      return next(AppError.unauthorized("The MAX Chat browser session is invalid or expired", "INVALID_TOKEN"));
    }
    if (!oauth.scopes.includes("account:read")) {
      return next(AppError.forbidden("MAX Chat needs account access to view your devices and sign-in history.", "INSUFFICIENT_SCOPE"));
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
