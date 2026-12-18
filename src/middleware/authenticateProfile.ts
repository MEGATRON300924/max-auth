import { NextFunction, Request, Response } from "express";
import { authenticate } from "./authenticate";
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

/**
 * Profile endpoints accept both first-party MAX Auth session JWTs and OAuth
 * access tokens. OAuth writes require the dedicated profile:write permission.
 */
export async function authenticateProfile(req: Request, res: Response, next: NextFunction) {
  const header = req.header("authorization");
  const bearerToken = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const cookieToken = !bearerToken ? browserOAuthCookie(req) : "";
  const token = bearerToken || cookieToken;
  if (cookieToken && req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
    const originFailure = assertBrowserOrigin(req);
    if (originFailure) return next(originFailure);
  }
  if (!token || (bearerToken && token.split(".").length === 3)) return authenticate(req, res, next);

  try {
    const oauth = await oauthService.introspect(token);
    if (!oauth.active) {
      return next(AppError.unauthorized("Invalid or expired OAuth access token", "INVALID_OAUTH_TOKEN"));
    }

    const canRead = oauth.scopes.includes("profile") ||
      oauth.scopes.includes("profile:read") ||
      oauth.scopes.includes("profile:write");
    const canWrite = oauth.scopes.includes("profile:write");

    if (req.method === "GET" && !canRead) {
      return next(AppError.forbidden("This application has not been granted permission to read your MAX profile.", "INSUFFICIENT_SCOPE"));
    }
    if (req.method !== "GET" && !canWrite) {
      return next(AppError.forbidden("Updating your MAX profile requires the profile:write permission. Reconnect MAX Chat and approve this permission.", "INSUFFICIENT_SCOPE"));
    }

    req.user = {
      sub: oauth.user.id,
      username: oauth.user.username,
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
