import { createHash } from "node:crypto";
import { Request, Response } from "express";
import { prisma } from "../src/database/prisma";
import { authenticatePartner } from "../src/middleware/authenticatePartner";
import { authenticateMaxService } from "../src/middleware/serviceAuthenticate";

jest.mock("../src/database/prisma", () => ({
  prisma: {
    partnerIntegrationCredential: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
  },
}));

jest.mock("../src/config/env", () => ({
  env: { MAX_AUTH_SERVICE_TOKEN: "service-secret" },
}));

const partnerDb = prisma.partnerIntegrationCredential as unknown as {
  findUnique: jest.Mock;
  update: jest.Mock;
};

function serviceRequest(token?: string, userId = "user-1") {
  return {
    headers: {
      ...(token ? { "x-max-auth-service-token": token } : {}),
      "x-max-user-id": userId,
    },
    params: { userId },
  } as unknown as Request;
}

function partnerRequest(secret = "partner-secret") {
  return {
    header: (name: string) => ({
      "x-max-partner-client-id": "partner-client",
      "x-max-partner-client-secret": secret,
    }[name]),
  } as unknown as Request;
}

function credential(overrides: Record<string, unknown> = {}) {
  return {
    id: "credential-1",
    applicationId: "application-1",
    clientId: "partner-client",
    secretHash: createHash("sha256").update("partner-secret", "utf8").digest("hex"),
    revokedAt: null,
    expiresAt: null,
    application: {
      status: "APPROVED",
      approvedScopes: ["hosting.servers.read"],
      integrationName: "Test Partner",
      businessId: "business-record-1",
      business: { id: "business-1", businessId: "biz_test", status: "ACTIVE" },
    },
    ...overrides,
  };
}

describe("MAX internal service authentication", () => {
  it("rejects a missing service credential", () => {
    const next = jest.fn();
    authenticateMaxService(serviceRequest(), {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
  });

  it("rejects an invalid service credential", () => {
    const next = jest.fn();
    authenticateMaxService(serviceRequest("wrong-secret"), {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
  });

  it("binds the asserted MAX user to the route user ID", () => {
    const req = serviceRequest("service-secret", "user-1");
    req.headers["x-max-user-id"] = "user-2";
    const next = jest.fn();
    authenticateMaxService(req, {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
  });

  it("accepts a valid service credential with matching user context", () => {
    const next = jest.fn();
    authenticateMaxService(serviceRequest("service-secret"), {} as Response, next);
    expect(next).toHaveBeenCalledWith();
  });
});

describe("MAX partner credential authentication", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    partnerDb.findUnique.mockResolvedValue(credential());
    partnerDb.update.mockResolvedValue({});
  });

  it("accepts only an active approved partner and records credential use", async () => {
    const req = partnerRequest() as Request & { partner?: { applicationId: string; businessId: string; scopes: string[] } };
    const next = jest.fn();
    await authenticatePartner(req, {} as Response, next);
    expect(req.partner).toMatchObject({
      applicationId: "application-1",
      businessId: "business-record-1",
      businessKey: "biz_test",
      scopes: ["hosting.servers.read"],
    });
    expect(partnerDb.update).toHaveBeenCalledWith({
      where: { id: "credential-1" },
      data: { lastUsedAt: expect.any(Date) },
    });
    expect(next).toHaveBeenCalledWith();
  });

  it.each([
    ["revoked credential", { revokedAt: new Date() }],
    ["expired credential", { expiresAt: new Date(Date.now() - 1000) }],
    ["unapproved application", { application: { ...credential().application, status: "PENDING" } }],
    ["inactive business", { application: { ...credential().application, business: { ...credential().application.business, status: "SUSPENDED" } } }],
  ])("rejects %s", async (_label, override) => {
    partnerDb.findUnique.mockResolvedValue(credential(override));
    const next = jest.fn();
    await authenticatePartner(partnerRequest(), {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
    expect(partnerDb.update).not.toHaveBeenCalled();
  });

  it("rejects a wrong secret without updating last-used metadata", async () => {
    const next = jest.fn();
    await authenticatePartner(partnerRequest("wrong-secret"), {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
    expect(partnerDb.update).not.toHaveBeenCalled();
  });

  it("preserves database failures", async () => {
    const databaseError = new Error("database unavailable");
    partnerDb.findUnique.mockRejectedValue(databaseError);
    const next = jest.fn();
    await authenticatePartner(partnerRequest(), {} as Response, next);
    expect(next).toHaveBeenCalledWith(databaseError);
  });
});
