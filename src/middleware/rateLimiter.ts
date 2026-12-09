import rateLimit from "express-rate-limit";
import { env } from "../config/env";

/** General-purpose API rate limiter — applied globally. */
export const globalRateLimiter = rateLimit({
  // Server-to-server MAX Backend introspection is separately protected by
  // MAX_AUTH_SERVICE_TOKEN. It runs on every authenticated backend request
  // and must not consume the public browser/API IP budget.
  skip: (req) =>
    req.method === "POST" &&
    req.originalUrl.split("?")[0] === "/api/v1/oauth/introspect",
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
