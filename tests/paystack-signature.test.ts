import { createHmac } from "crypto";
import { verifyPaystackWebhookSignature } from "../src/services/paystack.service";

describe("Paystack webhook signature verification", () => {
  const rawBody = Buffer.from('{"event":"charge.success","data":{"reference":"MAX123"}}');

  it("accepts a valid legacy X-Paystack-Signature", () => {
    const legacySignature = createHmac("sha512", process.env.PAYSTACK_SECRET_KEY!)
      .update(rawBody)
      .digest("hex");
    expect(verifyPaystackWebhookSignature(rawBody, { legacySignature })).toBe(true);
  });

  it("rejects a modified raw body for the legacy signature", () => {
    const legacySignature = createHmac("sha512", process.env.PAYSTACK_SECRET_KEY!)
      .update(rawBody)
      .digest("hex");
    expect(verifyPaystackWebhookSignature(Buffer.from(rawBody.toString() + " "), { legacySignature })).toBe(false);
  });

  it("accepts a valid timestamped Paystack-Signature", () => {
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha512", process.env.PAYSTACK_WEBHOOK_SECRET!)
      .update(String(timestamp) + ".")
      .update(rawBody)
      .digest("hex");
    const header = `t=${timestamp},v1=whk_test:${signature}`;
    expect(verifyPaystackWebhookSignature(rawBody, { paystackSignature: header })).toBe(true);
  });

  it("rejects a malformed timestamp instead of accepting a non-numeric value", () => {
    const signature = createHmac("sha512", process.env.PAYSTACK_WEBHOOK_SECRET!)
      .update("not-a-timestamp.")
      .update(rawBody)
      .digest("hex");
    expect(verifyPaystackWebhookSignature(rawBody, {
      paystackSignature: `t=not-a-timestamp,v1=whk_test:${signature}`,
    })).toBe(false);
  });

  it("rejects stale timestamped signatures", () => {
    const timestamp = Math.floor(Date.now() / 1000) - 301;
    const signature = createHmac("sha512", process.env.PAYSTACK_WEBHOOK_SECRET!)
      .update(String(timestamp) + ".")
      .update(rawBody)
      .digest("hex");
    const header = `t=${timestamp},v1=whk_test:${signature}`;
    expect(verifyPaystackWebhookSignature(rawBody, { paystackSignature: header })).toBe(false);
  });

  it("rejects requests without a raw body or valid signature", () => {
    expect(verifyPaystackWebhookSignature(undefined, { legacySignature: "invalid" })).toBe(false);
    expect(verifyPaystackWebhookSignature(rawBody, {})).toBe(false);
  });
});
