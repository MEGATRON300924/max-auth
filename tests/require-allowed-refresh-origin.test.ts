import { Request, Response, NextFunction } from "express";
import { requireAllowedRefreshOrigin } from "../src/middleware/requireAllowedRefreshOrigin";

function makeRequest(headers: Record<string, string> = {}) {
  return {
    get: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
}

describe("MAX Auth allowed refresh origins", () => {
  it.each([
    "https://myaccount.max-ai.name.ng",
    "https://api.max-ai.name.ng",
  ])("allows refresh requests from %s", (origin) => {
    const next = jest.fn() as unknown as NextFunction;

    requireAllowedRefreshOrigin(
      makeRequest({ origin, "sec-fetch-site": "same-site" }),
      {} as Response,
      next,
    );

    expect(next).toHaveBeenCalledWith();
  });

  it("rejects an untrusted sibling origin", () => {
    const next = jest.fn() as unknown as NextFunction;

    requireAllowedRefreshOrigin(
      makeRequest({ origin: "https://attacker.max-ai.name.ng", "sec-fetch-site": "same-site" }),
      {} as Response,
      next,
    );

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ code: "REFRESH_ORIGIN_NOT_ALLOWED" }));
  });
});
