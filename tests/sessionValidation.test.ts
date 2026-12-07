import { isNativeSessionValid, type NativeSessionRecord } from "../src/security/sessionValidation";

describe("canonical native session validation", () => {
  const now = new Date("2026-12-07T12:00:00.000Z");
  const activeSession: NativeSessionRecord = {
    userId: "user-1",
    isRevoked: false,
    expiresAt: new Date("2026-12-20T12:00:00.000Z"),
    absoluteExpiresAt: new Date("2027-01-07T12:00:00.000Z"),
    user: { status: "ACTIVE" },
  };

  it("accepts a matching active session inside both expiry limits", () => {
    expect(isNativeSessionValid(activeSession, "user-1", now)).toBe(true);
  });

  it.each([
    ["missing session", null, "user-1"],
    ["revoked session", { ...activeSession, isRevoked: true }, "user-1"],
    ["idle expiry", { ...activeSession, expiresAt: now }, "user-1"],
    ["absolute expiry", { ...activeSession, absoluteExpiresAt: now }, "user-1"],
    ["subject mismatch", activeSession, "another-user"],
    ["inactive account", { ...activeSession, user: { status: "SUSPENDED" } }, "user-1"],
  ])("rejects %s", (_label, session, subject) => {
    expect(isNativeSessionValid(session as NativeSessionRecord | null, subject as string, now)).toBe(false);
  });
});
