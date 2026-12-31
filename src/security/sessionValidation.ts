export interface NativeSessionRecord {
  userId: string;
  isRevoked: boolean;
  expiresAt: Date;
  absoluteExpiresAt: Date;
  user: { status: string; parentalApprovalGraceUntil?: Date | null };
}

/**
 * Canonical validity policy for first-party MAX session JWTs.
 * OAuth access tokens are opaque and must continue through introspection instead.
 */
export function isNativeSessionValid(
  session: NativeSessionRecord | null | undefined,
  subject: string,
  now: Date = new Date()
): boolean {
  return Boolean(
    session &&
    !session.isRevoked &&
    session.expiresAt.getTime() > now.getTime() &&
    session.absoluteExpiresAt.getTime() > now.getTime() &&
    session.userId === subject &&
    session.user.status === "ACTIVE" &&
    (!session.user.parentalApprovalGraceUntil || session.user.parentalApprovalGraceUntil.getTime() > now.getTime())
  );
}
