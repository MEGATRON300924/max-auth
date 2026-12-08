import { Request, Response } from "express";
import { prisma } from "../src/database/prisma";
import { requireAdminPermission } from "../src/middleware/requireAdminPermission";

jest.mock("../src/database/prisma", () => ({
  prisma: { user: { findUnique: jest.fn() } },
}));

const findUser = prisma.user.findUnique as jest.Mock;

function request() {
  return { user: { sub: "admin-user" } } as unknown as Request;
}

describe("requireAdminPermission", () => {
  beforeEach(() => jest.clearAllMocks());

  it("rejects requests without an authenticated principal", async () => {
    const req = { user: undefined } as unknown as Request;
    const next = jest.fn();
    await requireAdminPermission("user_management")(req, {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
    expect(findUser).not.toHaveBeenCalled();
  });

  it.each([
    ["missing administrator", null],
    ["non-admin account", { isAdmin: false, status: "ACTIVE", adminAccess: { isActive: true, fullAccess: true, permissions: [] } }],
    ["suspended account", { isAdmin: true, status: "SUSPENDED", adminAccess: { isActive: true, fullAccess: true, permissions: [] } }],
    ["revoked admin access", { isAdmin: true, status: "ACTIVE", adminAccess: { isActive: false, fullAccess: true, permissions: [] } }],
    ["missing permission", { isAdmin: true, status: "ACTIVE", adminAccess: { isActive: true, fullAccess: false, permissions: ["system_diagnostics"] } }],
  ])("denies %s", async (_label, user) => {
    findUser.mockResolvedValue(user);
    const next = jest.fn();
    await requireAdminPermission("user_management")(request(), {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 403 });
  });

  it("allows the explicitly granted permission", async () => {
    findUser.mockResolvedValue({
      isAdmin: true,
      status: "ACTIVE",
      adminAccess: { isActive: true, fullAccess: false, permissions: ["user_management"] },
    });
    const next = jest.fn();
    await requireAdminPermission("user_management")(request(), {} as Response, next);
    expect(next).toHaveBeenCalledWith();
  });

  it("allows full access only for an active administrator", async () => {
    findUser.mockResolvedValue({
      isAdmin: true,
      status: "ACTIVE",
      adminAccess: { isActive: true, fullAccess: true, permissions: [] },
    });
    const next = jest.fn();
    await requireAdminPermission("security_management")(request(), {} as Response, next);
    expect(next).toHaveBeenCalledWith();
  });

  it("preserves database failures", async () => {
    const databaseError = new Error("database unavailable");
    findUser.mockRejectedValue(databaseError);
    const next = jest.fn();
    await requireAdminPermission("user_management")(request(), {} as Response, next);
    expect(next).toHaveBeenCalledWith(databaseError);
  });
});
