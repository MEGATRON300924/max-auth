import crypto from "node:crypto";
import { Response } from "express";
import { AppError } from "../utils/AppError";

// State-specific cookie names allow independent provider flows in separate tabs.
const COOKIE_PREFIX = "max_oauth_browser_";
const BINDING_TTL_MS = 10 * 60 * 1000;

function digest(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function createOAuthBrowserBinding() {
  const value = crypto.randomBytes(32).toString("base64url");
  return { value, hash: digest(value) };
}

export function oauthBrowserBindingCookieName(state: string): string {
  return COOKIE_PREFIX + digest(state).slice(0, 32);
}

export function setOAuthBrowserBindingCookie(res: Response, state: string, value: string): void {
  res.cookie(oauthBrowserBindingCookieName(state), value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: BINDING_TTL_MS,
  });
}

export function clearOAuthBrowserBindingCookie(res: Response, state?: string): void {
  if (!state) return;
  res.clearCookie(oauthBrowserBindingCookieName(state), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
  });
}

function readCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    const raw = part.slice(separator + 1).trim();
    try { return decodeURIComponent(raw); } catch { return null; }
  }
  return null;
}

/**
 * Require proof that the callback returned to the browser that initiated the
 * MAX connection flow. OAuth state alone is not sufficient because it can be
 * forwarded to another person along with the provider authorization URL.
 */
export function assertOAuthBrowserBinding(state: string, expectedHash: string | null | undefined, cookieHeader: string | undefined): void {
  if (!expectedHash) {
    throw AppError.forbidden("Restart this connection from the same browser. The browser security check is missing.", "OAUTH_BROWSER_BINDING_REQUIRED");
  }
  const supplied = readCookie(cookieHeader, oauthBrowserBindingCookieName(state));
  if (!supplied) {
    throw AppError.forbidden("This authorization was completed in a different browser. Restart the connection from the browser that started it.", "OAUTH_BROWSER_BINDING_MISMATCH");
  }
  const actual = Buffer.from(digest(supplied), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw AppError.forbidden("This authorization was completed in a different browser. Restart the connection from the browser that started it.", "OAUTH_BROWSER_BINDING_MISMATCH");
  }
}
