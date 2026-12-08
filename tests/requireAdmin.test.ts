import { Request, Response, NextFunction } from "express";
import { prisma } from "../src/database/prisma";
import { requireAdmin } from "../src/middleware/requireAdmin";

jest.mock("../src/database/prisma", () => ({
  prisma: { user: { findUnique: jest.fn() } },
}));

const findUser = prisma.user.findUnique as jest.Mock;

function request(withUser = true) {
  return {
    user: withUser ? { sub: "user-1" } : undefined,
  } as unknown as Request;
}

describe("requireAdmin", () => {
  beforeEach(() => jest.clearAllMocks());

  it("rejects requests without an authenticated user", async () => {
    const next = jest.fn();
    await requireAdmin(request(false), {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
    expect(findUser).not.toHaveBeenCalled();
  });

  it.each([
    ["missing account", null],
    ["non-administrator", { isAdmin: false, status: "ACTIVE" }],
    ["suspended administrator", { isAdmin: true, status: "SUSPENDED" }],
    ["pending administrator", { isAdmin: true, status: "PENDING" }],
  ])("rejects %s", async (_label, user) => {
    findUser.mockResolvedValue(user);
    const next = jest.fn();
    await requireAdmin(request(), {} as Response, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 403 });
  });

  it("allows an active administrator", async () => {
    findUser.mockResolvedValue({ isAdmin: true, status: "ACTIVE" });
    const next = jest.fn();
    await requireAdmin(request(), {} as Response, next);
    expect(next).toHaveBeenCalledWith();
  });

  it("preserves database errors instead of converting them to authorization failures", async () => {
    const databaseError = new Error("database unavailable");
    findUser.mockRejectedValue(databaseError);
    const next = jest.fn();
    await requireAdmin(request(), {} as Response, next);
    expect(next).toHaveBeenCalledWith(databaseError);
  });
});
