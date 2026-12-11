import crypto from "crypto";
import { ConnectedProvider } from "@prisma/client";
import { prisma } from "../src/database/prisma";
import { connectedAccountsService } from "../src/services/connectedAccounts.service";
import { linkConnectedAccount } from "../src/services/connectedAccountLink.service";

jest.mock("../src/database/prisma", () => ({
  prisma: {
    oAuthIntegrationState: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
  },
}));

jest.mock("../src/services/connectedAccountLink.service", () => ({
  linkConnectedAccount: jest.fn(),
}));

jest.mock("../src/services/audit.service", () => ({
  auditService: { record: jest.fn() },
}));

const integrationState = prisma.oAuthIntegrationState as unknown as {
  findUnique: jest.Mock;
  updateMany: jest.Mock;
};

describe("connected-account OAuth browser binding", () => {
  const state = "provider-state-from-the-authorization-url";
  const bindingSecret = "secret-cookie-only-in-the-starting-browser";

  beforeEach(() => {
    jest.clearAllMocks();
    integrationState.findUnique.mockResolvedValue({
      id: "integration-state-1",
      provider: ConnectedProvider.SPOTIFY,
      stateHash: crypto.createHash("sha256").update(state).digest("hex"),
      userId: "attacker-max-user",
      verifierEnc: "not-used-before-binding-check",
      browserBindingHash: crypto.createHash("sha256").update(bindingSecret).digest("hex"),
      usedAt: null,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });
  });

  it("does not exchange or link a provider account when the callback browser has no binding cookie", async () => {
    const fetchSpy = jest.spyOn(global, "fetch").mockRejectedValue(new Error("Provider must not be contacted"));
    const req = { headers: {}, ip: "127.0.0.1" } as any;

    await expect(connectedAccountsService.handleSpotifyCallback({ code: "provider-code", state }, req))
      .rejects.toMatchObject({ code: "OAUTH_BROWSER_BINDING_MISMATCH" });

    expect(integrationState.updateMany).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(linkConnectedAccount).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("rejects a cookie from a different browser before claiming the OAuth state", async () => {
    const wrongCookie = "max_oauth_browser_" + crypto.createHash("sha256").update(state).digest("hex").slice(0, 32) + "=attacker-cookie";
    const req = { headers: { cookie: wrongCookie }, ip: "127.0.0.1" } as any;

    await expect(connectedAccountsService.handleSpotifyCallback({ code: "provider-code", state }, req))
      .rejects.toMatchObject({ code: "OAUTH_BROWSER_BINDING_MISMATCH" });

    expect(integrationState.updateMany).not.toHaveBeenCalled();
    expect(linkConnectedAccount).not.toHaveBeenCalled();
  });

  it("accepts the initiating browser's binding cookie", () => {
    const cookieName = "max_oauth_browser_" + crypto.createHash("sha256").update(state).digest("hex").slice(0, 32);
    const { assertOAuthBrowserBinding } = require("../src/security/oauthBrowserBinding");
    expect(() => assertOAuthBrowserBinding(
      state,
      crypto.createHash("sha256").update(bindingSecret).digest("hex"),
      cookieName + "=" + encodeURIComponent(bindingSecret),
    )).not.toThrow();
  });
});
