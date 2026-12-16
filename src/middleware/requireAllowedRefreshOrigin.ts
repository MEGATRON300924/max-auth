import { NextFunction, Request, Response } from "express";
import { env } from "../config/env";
import { AppError } from "../utils/AppError";

/**
 * SameSite cookies are scoped to the registrable domain, not individual MAX
 * subdomains. Validate the initiating browser origin on refresh so an
 * untrusted sibling subdomain cannot trigger refresh-token rotation with the
 * host-only cookie. Some browser/proxy combinations omit Origin on a
 * same-site fetch but retain Referer; in that case validate Referer's origin.
 * Non-browser clients that send neither header remain supported.
 */
export function requireAllowedRefreshOrigin(req: Request, _res: Response, next: NextFunction) {
  const origin = req.get("origin");
  const referer = req.get("referer");
  const fetchSite = req.get("sec-fetch-site");
  const firstPartyOrigins = [
    "https://max-ai.name.ng",
    "https://www.max-ai.name.ng",
    "https://api.max-ai.name.ng",
    "https://myaccount.max-ai.name.ng",
    "https://auth.max-ai.name.ng",
    "https://developers.max-ai.name.ng",
    "https://home.max-ai.name.ng",
    "https://chat.max-ai.name.ng",
    "https://teachers.max-ai.name.ng",
    "https://schools.max-ai.name.ng",
    "https://max-spotlight-graph.vercel.app",
    "https://spotlight.max-ai.name.ng",
  ];
  const allowedOrigins = new Set([...env.CORS_ALLOWED_ORIGINS, ...firstPartyOrigins]);

  // Origin is authoritative when present. When a browser omits it, use only
  // the Referer origin (never its path, query, or fragment) as the fallback.
  let requestOrigin = origin;
  if (!requestOrigin && referer) {
    try {
      requestOrigin = new URL(referer).origin;
    } catch {
      return next(AppError.forbidden("This origin is not allowed to refresh a MAX Auth session.", "REFRESH_ORIGIN_NOT_ALLOWED"));
    }
  }

  if (requestOrigin && !allowedOrigins.has(requestOrigin)) {
    return next(AppError.forbidden("This origin is not allowed to refresh a MAX Auth session.", "REFRESH_ORIGIN_NOT_ALLOWED"));
  }

  // If neither browser origin signal is available, only same-origin browser
  // requests are accepted. A same-site request alone is not enough because
  // an untrusted sibling subdomain is also considered same-site by browsers.
  if (!requestOrigin && fetchSite && fetchSite !== "same-origin") {
    return next(AppError.forbidden("Cross-origin refresh requests are not allowed.", "REFRESH_ORIGIN_NOT_ALLOWED"));
  }

  return next();
}
