import { AppError } from "./AppError";

/**
 * A provider refresh token is known to be unusable only when the OAuth token
 * endpoint explicitly reports an invalid/revoked refresh grant. Network
 * failures, rate limits, server errors, invalid client configuration, and
 * unrelated API 401/403 responses must not force users through OAuth again.
 */
export function isInvalidOAuthRefreshGrant(error: unknown): boolean {
  if (!(error instanceof AppError) || !error.code.endsWith("_REQUEST_FAILED")) return false;

  const details = error.details && typeof error.details === "object"
    ? error.details as { error?: unknown; providerError?: unknown; providerCode?: unknown }
    : {};
  const providerError = String(details.error ?? details.providerError ?? details.providerCode ?? "").toLowerCase();
  const message = error.message.toLowerCase();

  return [
    "invalid_grant",
    "bad_refresh_token",
    "invalid_refresh_token",
    "refresh_token_invalid",
  ].includes(providerError) ||
    /\\b(invalid_grant|bad_refresh_token|invalid_refresh_token)\\b/.test(message);
}
