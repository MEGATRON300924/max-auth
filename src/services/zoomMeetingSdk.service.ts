import crypto from "node:crypto";

export type ZoomMeetingSdkRole = 0 | 1;

export type ZoomMeetingSdkSignatureInput = {
  clientId: string;
  clientSecret: string;
  meetingNumber: string;
  role: ZoomMeetingSdkRole;
  nowSeconds?: number;
};

export function createZoomMeetingSdkSignature(input: ZoomMeetingSdkSignatureInput) {
  if (!input.clientId || !input.clientSecret) throw new Error("Zoom Meeting SDK credentials are required.");
  if (!/^[0-9]{9,11}$/.test(input.meetingNumber)) throw new Error("A valid Zoom meeting number is required.");
  if (input.role !== 0 && input.role !== 1) throw new Error("A valid Zoom Meeting SDK role is required.");

  const issuedAt = Math.floor(input.nowSeconds ?? Date.now() / 1000) - 30;
  const expiresAt = issuedAt + 2 * 60 * 60;
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    appKey: input.clientId,
    mn: input.meetingNumber,
    role: input.role,
    iat: issuedAt,
    exp: expiresAt,
    tokenExp: expiresAt
  })).toString("base64url");
  const unsigned = header + "." + payload;
  const signature = crypto.createHmac("sha256", input.clientSecret).update(unsigned).digest("base64url");
  return { signature: unsigned + "." + signature, expiresAt };
}
