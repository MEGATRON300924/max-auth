import { Request, Response, NextFunction } from "express";
import { authenticateConnectedAccounts } from "../src/middleware/authenticateConnectedAccounts";
import { authenticate } from "../src/middleware/authenticate";
import { oauthService } from "../src/services/oauth.service";
import { integrationEntitlementService } from "../src/services/integrationEntitlement.service";

jest.mock("../src/middleware/authenticate", () => ({
  authenticate: jest.fn((req: Request, _res: Response, next: NextFunction) => {
    (req as any).user = { sub: "native-user" };
    return next();
  })
}));
jest.mock("../src/services/oauth.service", () => ({
  oauthService: { introspect: jest.fn() }
}));
jest.mock("../src/services/integrationEntitlement.service", () => ({
  integrationEntitlementService: { authorizeRequest: jest.fn() }
}));

const authenticateMock = authenticate as jest.Mock;
const introspectMock = oauthService.introspect as jest.Mock;
const authorizeRequestMock = integrationEntitlementService.authorizeRequest as jest.Mock;

function makeRequest(token: string, method = "GET", path = "/github/repos") {
  return {
    method,
    path,
    header: (name: string) => name.toLowerCase() === "authorization" ? `Bearer ${token}` : undefined,
    user: undefined
  } as unknown as Request;
}
function makeResponse() {
  return { setHeader: jest.fn() } as unknown as Response;
}

describe("connected account entitlement enforcement middleware", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    authorizeRequestMock.mockResolvedValue(null);
    introspectMock.mockResolvedValue({
      active: true,
      client_id: "max_client_OHnbfpb_bEfwe1z9",
      user: { id: "oauth-user", username: "test-user", displayName: "Test User" },
      scopes: ["connected-apps:read", "connected-apps:write", "profile:write"]
    });
  });

  it("checks integration entitlement after native session authentication", async () => {
    const req = makeRequest("header.payload.signature", "POST", "/google/gmail/messages/send");
    const next = jest.fn();

    await authenticateConnectedAccounts(req, makeResponse(), next);

    expect(authenticateMock).toHaveBeenCalled();
    expect(authorizeRequestMock).toHaveBeenCalledWith("native-user", "/google/gmail/messages/send", "POST");
    expect(next).toHaveBeenCalledWith();
  });

  it("checks integration entitlement after OAuth token introspection", async () => {
    const req = makeRequest("opaque-oauth-token", "GET", "/github/repos");
    const next = jest.fn();

    await authenticateConnectedAccounts(req, makeResponse(), next);

    expect(authorizeRequestMock).toHaveBeenCalledWith("oauth-user", "/github/repos", "GET");
    expect(next).toHaveBeenCalledWith();
  });

  it("returns plan denials instead of allowing the provider request", async () => {
    const denial = Object.assign(new Error("Plan restricted"), { statusCode: 403, code: "INTEGRATION_PLAN_RESTRICTED" });
    authorizeRequestMock.mockRejectedValue(denial);
    const next = jest.fn();

    await authenticateConnectedAccounts(
      makeRequest("opaque-oauth-token", "POST", "/google/gmail/messages/send"),
      makeResponse(),
      next
    );

    expect(next).toHaveBeenCalledWith(denial);
  });
});
