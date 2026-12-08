import request from "supertest";
import { createApp } from "../src/app";
import { env } from "../src/config/env";

describe("OIDC discovery metadata contract", () => {
  const app = createApp();

  it("publishes a stable issuer and the existing OAuth endpoint URLs", async () => {
    const response = await request(app).get("/.well-known/openid-configuration").expect(200);
    expect(response.body.issuer).toBe(env.OIDC_ISSUER);
    expect(response.body.authorization_endpoint).toBe(`${env.APP_URL}/api/v1/oauth/authorize`);
    expect(response.body.token_endpoint).toBe(`${env.APP_URL}/api/v1/oauth/token`);
    expect(response.body.userinfo_endpoint).toBe(`${env.APP_URL}/api/v1/oauth/userinfo`);
    expect(response.body.jwks_uri).toBe(`${env.APP_URL}/.well-known/jwks.json`);
    expect(response.body.response_types_supported).toContain("code");
    expect(response.body.grant_types_supported).toEqual(expect.arrayContaining(["authorization_code", "refresh_token"]));
    expect(response.body.code_challenge_methods_supported).toContain("S256");
    expect(response.body.id_token_signing_alg_values_supported).toContain("RS256");
  });

  it("does not advertise implicit or password grants", async () => {
    const response = await request(app).get("/.well-known/openid-configuration").expect(200);
    expect(response.body.grant_types_supported).not.toContain("password");
    expect(response.body.grant_types_supported).not.toContain("implicit");
    expect(response.body.response_types_supported).not.toContain("token");
  });
});
