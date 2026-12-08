import { Request, Response, NextFunction } from "express";
import { authenticateOAuthAdmin } from "../src/middleware/authenticateOAuthAdmin";
import { prisma } from "../src/database/prisma";
import { sessionRepository } from "../src/repositories/session.repository";
import { verifyAccessToken } from "../src/security/jwt";
import { oauthService } from "../src/services/oauth.service";

jest.mock("../src/database/prisma", () => ({
  prisma: { user: { findUnique: jest.fn() } },
}));
jest.mock("../src/repositories/session.repository", () => ({
  sessionRepository: { findById: jest.fn() },
}));
jest.mock("../src/security/jwt", () => ({
  verifyAccessToken: jest.fn(),
}));
jest.mock("../src/services/oauth.service", () => ({
  oauthService: { introspect: jest.fn() },
}));

const findUser = prisma.user.findUnique as jest.Mock;
const findSession = sessionRepository.findById as jest.Mock;
const verifyToken = verifyAccessToken as jest.Mock;
const introspect = oauthService.introspect as jest.Mock;

function request() {
  return {
    header: (name: string) => name.toLowerCase() === "authorization" ? "Bearer native-session-token" : undefined,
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

const adminUser = {
  id: "user-1",
  username: "admin",
  isAdmin: true,
  status: "ACTIVE",
  adminAccess: { permissions: ["system_diagnostics"], fullAccess: false, isActive: true },
};

describe("authenticateOAuthAdmin native sessions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    verifyToken.mockReturnValue({ sub: "user-1", sessionId: "session-1" });
    findSession.mockResolvedValue(activeSession);
    findUser.mockResolvedValue(adminUser);
  });

  it("rejects a native session past its absolute expiry", async () => {
    findSession.mockResolvedValue({
      ...activeSession,
      absoluteExpiresAt: new Date("2026-12-07T00:00:00.000Z"),
    });
    const next = jest.fn();
    await authenticateOAuthAdmin(request(), {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
    expect(introspect).not.toHaveBeenCalled();
    expect(findUser).not.toHaveBeenCalled();
  });

  it("accepts a valid native session and applies admin permissions", async () => {
    const req = request() as Request & { maxAdmin?: { id: string; username: string } };
    const next = jest.fn();
    await authenticateOAuthAdmin(req, {} as Response, next);
    expect(req.maxAdmin).toEqual({ id: "user-1", username: "admin" });
    expect(next).toHaveBeenCalledWith();
    expect(introspect).not.toHaveBeenCalled();
  });

  it("does not downgrade a native-session database error into OAuth introspection", async () => {
    const databaseError = new Error("database unavailable");
    findSession.mockRejectedValue(databaseError);
    const next = jest.fn();
    await authenticateOAuthAdmin(request(), {} as Response, next);
    expect(next).toHaveBeenCalledWith(databaseError);
    expect(introspect).not.toHaveBeenCalled();
  });
});

describe("authenticateOAuthAdmin OAuth sessions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    verifyToken.mockImplementation(() => { throw new Error("opaque OAuth token"); });
    introspect.mockResolvedValue({
      active: true,
      client_id: "max_client_OHnbfpb_bEfwe1z9",
      user: { id: "user-1" },
      scopes: ["openid"],
    });
    findUser.mockResolvedValue(adminUser);
  });

  it("accepts the official MAX Chat OAuth client with openid scope for an active administrator", async () => {
    const req = request() as Request & { maxAdmin?: { id: string; username: string } };
    const next = jest.fn();
    await authenticateOAuthAdmin(req, {} as Response, next);
    expect(req.maxAdmin).toEqual({ id: "user-1", username: "admin" });
    expect(next).toHaveBeenCalledWith();
    expect(findSession).not.toHaveBeenCalled();
  });

  it("rejects OAuth tokens issued to other clients", async () => {
    introspect.mockResolvedValue({
      active: true,
      client_id: "max_client_untrusted",
      user: { id: "user-1" },
      scopes: ["openid"],
    });
    const next = jest.fn();
    await authenticateOAuthAdmin(request(), {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
    expect(findUser).not.toHaveBeenCalled();
  });

  it("rejects the official client when openid scope is absent", async () => {
    introspect.mockResolvedValue({
      active: true,
      client_id: "max_client_OHnbfpb_bEfwe1z9",
      user: { id: "user-1" },
      scopes: ["profile"],
    });
    const next = jest.fn();
    await authenticateOAuthAdmin(request(), {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
    expect(findUser).not.toHaveBeenCalled();
  });

  it("preserves OAuth introspection infrastructure errors", async () => {
    const databaseError = new Error("database unavailable");
    introspect.mockRejectedValue(databaseError);
    const next = jest.fn();
    await authenticateOAuthAdmin(request(), {} as Response, next);
    expect(next).toHaveBeenCalledWith(databaseError);
  });
});
