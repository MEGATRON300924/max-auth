import jwt from "jsonwebtoken";
import { signAccessToken, verifyAccessToken, signRefreshToken, verifyRefreshToken } from "../src/security/jwt";
import { env } from "../src/config/env";

describe("jwt security", () => {
  it("signs and verifies an access token", () => {
    const token = signAccessToken({ sub: "user-123", username: "megatron", tier: "FREE", sessionId: "session-abc" });
    const payload = verifyAccessToken(token);
    expect(payload.sub).toBe("user-123");
    expect(payload.type).toBe("access");
  });

  it("signs and verifies a refresh token", () => {
    const token = signRefreshToken({ sub: "user-123", sessionId: "session-abc", rememberMe: true });
    const payload = verifyRefreshToken(token);
    expect(payload.sessionId).toBe("session-abc");
    expect(payload.type).toBe("refresh");
  });

  it("rejects an access token when verified as a refresh token", () => {
    const token = signAccessToken({ sub: "user-123", username: "megatron", tier: "FREE", sessionId: "session-abc" });
    expect(() => verifyRefreshToken(token)).toThrow();
  });

  it("rejects a tampered token", () => {
    const token = signAccessToken({ sub: "user-123", username: "megatron", tier: "FREE", sessionId: "session-abc" });
    const tampered = token.slice(0, -2) + "xx";
    expect(() => verifyAccessToken(tampered)).toThrow();
  });

  it("pins native access tokens to HS256", () => {
    const token = jwt.sign(
      { sub: "user-123", username: "megatron", tier: "FREE", sessionId: "session-abc", type: "access" },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS384", issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE, expiresIn: "5m" }
    );
    expect(() => verifyAccessToken(token)).toThrow();
  });

  it("rejects access tokens with missing required identity claims", () => {
    const token = jwt.sign(
      { sub: "user-123", type: "access" },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE, expiresIn: "5m" }
    );
    expect(() => verifyAccessToken(token)).toThrow("Invalid access token claims");
  });

  it("rejects refresh tokens with malformed claims", () => {
    const token = jwt.sign(
      { sub: "user-123", sessionId: "session-abc", type: "refresh" },
      env.JWT_REFRESH_SECRET,
      { algorithm: "HS256", issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE, expiresIn: "5m" }
    );
    expect(() => verifyRefreshToken(token)).toThrow("Invalid refresh token claims");
  });
});
