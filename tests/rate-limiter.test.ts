import { Request } from "express";
import { shouldSkipGlobalRateLimit } from "../src/middleware/rateLimiter";

jest.mock("../src/config/env", () => ({
  env: {
    MAX_AUTH_SERVICE_TOKEN: "service-secret",
    RATE_LIMIT_WINDOW_MINUTES: 15,
    RATE_LIMIT_MAX_REQUESTS: 100,
    LOGIN_RATE_LIMIT_WINDOW_MINUTES: 15,
    LOGIN_RATE_LIMIT_MAX: 10,
  },
}));

function request(method: string, originalUrl: string, token?: string): Request {
  return {
    method,
    originalUrl,
    headers: token ? { "x-max-auth-service-token": token } : {},
  } as Request;
}

describe("global rate-limit service exemptions", () => {
  it("exempts authenticated MAX Backend entitlement lookups", () => {
    expect(shouldSkipGlobalRateLimit(
      request("GET", "/api/v1/internal/users/user-123/subscription-entitlements?source=chat", "service-secret"),
    )).toBe(true);
  });

  it("does not exempt entitlement lookups with a missing or invalid service token", () => {
    expect(shouldSkipGlobalRateLimit(
      request("GET", "/api/v1/internal/users/user-123/subscription-entitlements"),
    )).toBe(false);
    expect(shouldSkipGlobalRateLimit(
      request("GET", "/api/v1/internal/users/user-123/subscription-entitlements", "wrong-secret"),
    )).toBe(false);
  });

  it("does not exempt other internal routes", () => {
    expect(shouldSkipGlobalRateLimit(
      request("GET", "/api/v1/internal/users/user-123/profile", "service-secret"),
    )).toBe(false);
  });

  it("preserves the existing OAuth introspection exemption", () => {
    expect(shouldSkipGlobalRateLimit(
      request("POST", "/api/v1/oauth/introspect"),
    )).toBe(true);
  });

  it("does not exempt other methods or malformed entitlement paths", () => {
    expect(shouldSkipGlobalRateLimit(
      request("POST", "/api/v1/internal/users/user-123/subscription-entitlements", "service-secret"),
    )).toBe(false);
    expect(shouldSkipGlobalRateLimit(
      request("GET", "/api/v1/internal/users/a/b/subscription-entitlements", "service-secret"),
    )).toBe(false);
  });
});
