import { Request, Response, NextFunction } from "express";
import { authenticateSubscription } from "../src/middleware/authenticateSubscription";
import { authenticate } from "../src/middleware/authenticate";
import { oauthService } from "../src/services/oauth.service";

jest.mock("../src/middleware/authenticate", () => ({
  authenticate: jest.fn((_req: Request, _res: Response, next: NextFunction) => next()),
}));
jest.mock("../src/services/oauth.service", () => ({ oauthService: { introspect: jest.fn() } }));

const introspectMock = oauthService.introspect as jest.Mock;
const req = (token: string) => ({
  header: (n: string) => n.toLowerCase() === "authorization" ? `Bearer ${token}` : undefined,
  user: undefined,
}) as unknown as Request;
const res = {} as Response;

const chatToken = {
  active: true,
  client_id: "max_client_OHnbfpb_bEfwe1z9",
  user: { id: "u1", username: "tester", displayName: "T" },
  scopes: ["account:read"],
};

describe("authenticateSubscription", () => {
  beforeEach(() => { jest.clearAllMocks(); introspectMock.mockResolvedValue(chatToken); });

  it("sends JWTs through first-party authenticate", async () => {
    const next = jest.fn();
    await authenticateSubscription(req("a.b.c"), res, next);
    expect(authenticate).toHaveBeenCalled();
    expect(introspectMock).not.toHaveBeenCalled();
  });

  it("accepts an opaque MAX Chat token with account:read", async () => {
    const r = req("opaque"); const next = jest.fn();
    await authenticateSubscription(r, res, next);
    expect(next).toHaveBeenCalledWith();
    expect(r.user?.sub).toBe("u1");
  });

  it("rejects inactive tokens", async () => {
    introspectMock.mockResolvedValue({ active: false });
    const next = jest.fn();
    await authenticateSubscription(req("opaque"), res, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401, code: "INVALID_TOKEN" });
  });

  it("rejects other OAuth clients", async () => {
    introspectMock.mockResolvedValue({ ...chatToken, client_id: "other" });
    const next = jest.fn();
    await authenticateSubscription(req("opaque"), res, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 403 });
  });

  it("requires account:read", async () => {
    introspectMock.mockResolvedValue({ ...chatToken, scopes: ["openid"] });
    const next = jest.fn();
    await authenticateSubscription(req("opaque"), res, next);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 403, code: "INSUFFICIENT_SCOPE" });
  });

  it("passes through infrastructure errors", async () => {
    const boom = new Error("db down"); introspectMock.mockRejectedValue(boom);
    const next = jest.fn();
    await authenticateSubscription(req("opaque"), res, next);
    expect(next).toHaveBeenCalledWith(boom);
  });
});
