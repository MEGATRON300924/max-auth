import request from "supertest";
import { createApp } from "../src/app";

describe("MAX Auth first-party CORS origins", () => {
  const app = createApp();

  it.each([
    "https://myaccount.max-ai.name.ng",
    "https://api.max-ai.name.ng",
  ])("allows credentialed API requests from %s", async (origin) => {
    const response = await request(app)
      .options("/api/v1/auth/login")
      .set("Origin", origin)
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "content-type,authorization");

    expect(response.headers["access-control-allow-origin"]).toBe(origin);
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
    expect(response.headers["access-control-allow-methods"]).toContain("POST");
  });

  it("does not reflect an untrusted origin", async () => {
    const response = await request(app)
      .options("/api/v1/auth/login")
      .set("Origin", "https://attacker.example")
      .set("Access-Control-Request-Method", "POST");

    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
