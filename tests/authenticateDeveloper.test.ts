import { Request, Response } from "express";
import { authenticateDeveloper } from "../src/middleware/authenticateDeveloper";
import { sessionRepository } from "../src/repositories/session.repository";
import { verifyAccessToken } from "../src/security/jwt";
import { oauthService } from "../src/services/oauth.service";

jest.mock("../src/config/env", () => ({ env: { MAX_DEVELOPERS_CLIENT_IDS: "" } }));
jest.mock("../src/repositories/session.repository", () => ({
  sessionRepository: { findById: jest.fn(), touchActivity: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock("../src/security/jwt", () => ({ verifyAccessToken: jest.fn() }));
jest.mock("../src/services/oauth.service", () => ({ oauthService: { introspect: jest.fn() } }));

const findSession = sessionRepository.findById as jest.Mock;
const touchActivity = sessionRepository.touchActivity as jest.Mock;
const verifyToken = verifyAccessToken as jest.Mock;
const introspect = oauthService.introspect as jest.Mock;
const officialClientId = "max_client_llITDlGy6a2tSJBX";

function request(token = "opaque-oauth-token") {
  return {
    header: (name: string) => name.toLowerCase() === "authorization" ? `Bearer ${token}` : undefined,
  } as unknown as Request;
}

const activeSession = {
  id: "session-1",
  userId: "user-1",
  isRevoked: false,
  expiresAt: new Date("2027-01-01T00:00:00.000Z"),
  absoluteExpiresAt: new Date("2027-02-01T00:00:00.000Z"),
  user: { status: "ACTIVE" },
};

describe("authenticateDeveloper", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    verifyToken.mockImplementation(() => { throw new Error("not a native JWT"); });
  });

  it("accepts a valid native MAX session", async () => {
    verifyToken.mockReturnValue({ sub: "user-1", sessionId: "session-1" });
    findSession.mockResolvedValue(activeSession);
    const req = request("native-session-token") as Request & { user?: { sub: string } };
    const next = jest.fn();

    await authenticateDeveloper(req, {} as Response, next);

    expect(req.user).toMatchObject({ sub: "user-1" });
    expect(touchActivity).toHaveBeenCalledWith("session-1", activeSession.absoluteExpiresAt);
    expect(next).toHaveBeenCalledWith();
    expect(introspect).not.toHaveBeenCalled();
  });

  it("rejects a native session past absolute expiry", async () => {
    verifyToken.mockReturnValue({ sub: "user-1", sessionId: "session-1" });
    findSession.mockResolvedValue({
      ...activeSession,
      absoluteExpiresAt: new Date("2026-12-07T00:00:00.000Z"),
    });
    const next = jest.fn();

    await authenticateDeveloper(request("native-session-token"), {} as Response, next);

    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
    expect(introspect).not.toHaveBeenCalled();
  });

  it("accepts the allowlisted MAX for Developers OAuth client with developer:manage", async () => {
    introspect.mockResolvedValue({
      active: true,
      client_id: officialClientId,
      user: { id: "user-1", username: "maxuser" },
      scopes: ["openid", "developer:manage"],
    });
    const req = request() as Request & { user?: { sub: string } };
    const next = jest.fn();

    await authenticateDeveloper(req, {} as Response, next);

    expect(req.user).toMatchObject({ sub: "user-1" });
    expect(next).toHaveBeenCalledWith();
  });

  it("rejects an OAuth token issued to a non-developer client", async () => {
    introspect.mockResolvedValue({
      active: true,
      client_id: "max_client_untrusted",
      user: { id: "user-1" },
      scopes: ["developer:manage"],
    });
    const next = jest.fn();

    await authenticateDeveloper(request(), {} as Response, next);

    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 403, code: "DEVELOPER_CLIENT_NOT_ALLOWED" });
  });

  it("rejects an allowlisted developer client without developer:manage", async () => {
    introspect.mockResolvedValue({
      active: true,
      client_id: officialClientId,
      user: { id: "user-1" },
      scopes: ["openid", "profile"],
    });
    const next = jest.fn();

    await authenticateDeveloper(request(), {} as Response, next);

    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 403, code: "INSUFFICIENT_SCOPE" });
  });

  it("preserves OAuth introspection infrastructure errors", async () => {
    const databaseError = new Error("database unavailable");
    introspect.mockRejectedValue(databaseError);
    const next = jest.fn();

    await authenticateDeveloper(request(), {} as Response, next);

    expect(next).toHaveBeenCalledWith(databaseError);
  });

  it("preserves native-session repository failures", async () => {
    verifyToken.mockReturnValue({ sub: "user-1", sessionId: "session-1" });
    const databaseError = new Error("database unavailable");
    findSession.mockRejectedValue(databaseError);
    const next = jest.fn();

    await authenticateDeveloper(request("native-session-token"), {} as Response, next);

    expect(next).toHaveBeenCalledWith(databaseError);
    expect(introspect).not.toHaveBeenCalled();
  });
});
