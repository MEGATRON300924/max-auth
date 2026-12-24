import { resolveCookieDomain } from "../src/security/cookieDomain";

describe("shared MAX browser cookie domain", () => {
  it("defaults production browser sessions to the shared MAX parent domain", () => {
    expect(resolveCookieDomain(undefined, false, true)).toBe("max-ai.name.ng");
  });

  it("accepts the shared parent domain with or without a leading dot", () => {
    expect(resolveCookieDomain(".max-ai.name.ng", false, true)).toBe(".max-ai.name.ng");
    expect(resolveCookieDomain("max-ai.name.ng", false, true)).toBe("max-ai.name.ng");
  });

  it("rejects host-only and unrelated production cookie domains", () => {
    expect(() => resolveCookieDomain("auth.max-ai.name.ng", false, true)).toThrow(/COOKIE_DOMAIN must be max-ai\.name\.ng/);
    expect(() => resolveCookieDomain("example.com", false, true)).toThrow(/COOKIE_DOMAIN must be max-ai\.name\.ng/);
  });

  it("keeps localhost cookie behavior in local development", () => {
    expect(resolveCookieDomain(undefined, true, false)).toBe("localhost");
    expect(resolveCookieDomain("localhost", true, false)).toBe("localhost");
  });
});
