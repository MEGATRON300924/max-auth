import crypto from "node:crypto";
import { createZoomMeetingSdkSignature } from "../src/services/zoomMeetingSdk.service";

describe("Zoom Meeting SDK signature", () => {
  it("creates a Zoom-compatible HS256 JWT with the meeting and role claims", () => {
    const result = createZoomMeetingSdkSignature({
      clientId: "meeting-sdk-client-id",
      clientSecret: "meeting-sdk-client-secret",
      meetingNumber: "123456789",
      role: 1,
      nowSeconds: 1_800_000_000
    });
    const [header, payload, signature] = result.signature.split(".");
    expect(JSON.parse(Buffer.from(header, "base64url").toString("utf8"))).toEqual({ alg: "HS256", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    expect(claims).toEqual({
      appKey: "meeting-sdk-client-id",
      mn: "123456789",
      role: 1,
      iat: 1_799_999_970,
      exp: 1_800_007_170,
      tokenExp: 1_800_007_170
    });
    const expected = crypto.createHmac("sha256", "meeting-sdk-client-secret").update(header + "." + payload).digest("base64url");
    expect(signature).toBe(expected);
    expect(result.expiresAt).toBe(1_800_007_170);
  });

  it("rejects invalid meeting numbers and roles", () => {
    expect(() => createZoomMeetingSdkSignature({
      clientId: "id", clientSecret: "secret", meetingNumber: "abc", role: 0
    })).toThrow("A valid Zoom meeting number is required.");
    expect(() => createZoomMeetingSdkSignature({
      clientId: "id", clientSecret: "secret", meetingNumber: "123456789", role: 2 as 0
    })).toThrow("A valid Zoom Meeting SDK role is required.");
  });
});
