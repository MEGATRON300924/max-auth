import crypto from "crypto";
import rateLimit from "express-rate-limit";
import { Request } from "express";
import { env } from "../config/env";

function matchesServiceToken(supplied: string | undefined): boolean {
  const expected = env.MAX_AUTH_SERVICE_TOKEN;
  if (!supplied || !expected) return false;

  const suppliedBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expected);
  return suppliedBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(suppliedBuffer, expectedBuffer);
}

/**
 * Decide which trusted machine-to-machine requests should not consume the
 * public client-IP budget. The entitlement endpoint is authenticated again by
 * authenticateMaxService in internal.routes.ts; only a matching service token
 * is exempted here, so invalid-token attempts remain globally rate limited.
 */
export function shouldSkipGlobalRateLimit(req: Pick<Request, "method" | "originalUrl" | "headers">): boolean {
  const path = req.originalUrl.split("?")[0];

  if (req.method === "POST" && path === "/api/v1/oauth/introspect") {
    return true;
  }

  const isSubscriptionEntitlementLookup =
    req.method === "GET" &&
    /^\/api\/v1\/internal\/users\/[^/]+\/subscription-entitlements$/.test(path);

  if (!isSubscriptionEntitlementLookup) return false;

  const token = req.headers["x-max-auth-service-token"];
  return typeof token === "string" && matchesServiceToken(token);
}

/** General-purpose API rate limiter — applied globally. */
export const globalRateLimiter = rateLimit({
  // Trusted service-to-service calls are authenticated by their own middleware
  // and must not consume the shared public browser/API IP budget.
  skip: shouldSkipGlobalRateLimit,
  windowMs: env.RATE_LIMIT_WINDOW_MINUTES * 60 * 1000,
  max: env.RATE_LIMIT_MAX_REQUESTS,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "RATE_LIMITED", message: "Too many requests. Please slow down." },
  },
});

/** Strict limiter for login attempts — brute-force protection. */
export const loginRateLimiter = rateLimit({
  windowMs: env.LOGIN_RATE_LIMIT_WINDOW_MINUTES * 60 * 1000,
  max: env.LOGIN_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: {
    success: false,
    error: {
      code: "TOO_MANY_LOGIN_ATTEMPTS",
      message: "Too many login attempts. Please try again later.",
    },
  },
});

/** Tighter limiter for sensitive account-recovery endpoints. */
export const sensitiveActionRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: "TOO_MANY_ATTEMPTS",
      message: "Too many attempts. Please try again in an hour.",
    },
  },
});

/** Limiter for account registration to slow down mass account creation / bots. */
export const registerRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "TOO_MANY_REGISTRATIONS", message: "Too many accounts created from this network. Try again later." },
  },
});

/** OAuth endpoint limiter — protects authorization and token issuance from automated abuse. */
export const oauthRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "OAUTH_RATE_LIMITED", message: "Too many OAuth requests. Please try again later." },
  },
});


/**
 * Refresh-cookie requests are expected to be infrequent (normally once per
 * page bootstrap). Bound repeated missing-cookie/refresh attempts separately
 * from the broader API budget so a broken client or automated caller cannot
 * flood the auth service. The 60/minute IP budget allows normal multi-tab and
 * multi-product startup bursts while bounding sustained retries.
 */
export const refreshRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: "REFRESH_RATE_LIMITED",
      message: "Too many session refresh attempts. Please wait a moment and try again.",
    },
  },
});

/** Public waitlist endpoint: tightly limit registrations per client IP. */
export const newsletterRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { code: "NEWSLETTER_RATE_LIMITED", message: "Too many waitlist submissions. Please try again later." },
  },
});
