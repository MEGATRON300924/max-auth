import { createHmac } from "crypto";
import { verifyAgentOsWebhook } from "../src/services/agentos.service";

describe("AgentaOS webhook signature", () => {
  const secret = "test-webhook-secret";
  const body = Buffer.from(JSON.stringify({ id: "evt_test", type: "webhook.test" }));

  function signature(timestamp: number) {
    const digest = createHmac("sha256", secret)
      .update(String(timestamp) + ".")
      .update(body)
      .digest("hex");
    return `t=${timestamp},v1=${digest}`;
  }

  it("accepts a valid timestamped HMAC signature", () => {
    const now = 1_800_000_000;
    expect(verifyAgentOsWebhook(body, signature(now), secret, now)).toBe(true);
  });

  it("rejects a modified body", () => {
    const now = 1_800_000_000;
    expect(verifyAgentOsWebhook(Buffer.from("tampered"), signature(now), secret, now)).toBe(false);
  });

  it("rejects stale and future signatures", () => {
    const now = 1_800_000_000;
    expect(verifyAgentOsWebhook(body, signature(now - 301), secret, now)).toBe(false);
    expect(verifyAgentOsWebhook(body, signature(now + 1), secret, now)).toBe(false);
  });

  it("rejects missing secrets and malformed signatures", () => {
    expect(verifyAgentOsWebhook(body, signature(1_800_000_000), "", 1_800_000_000)).toBe(false);
    expect(verifyAgentOsWebhook(body, "not-a-signature", secret, 1_800_000_000)).toBe(false);
  });
});
