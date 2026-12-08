# MAX Auth OAuth Lifecycle Audit

Status: Code-review findings; no runtime changes in this document.
Reviewed against: `main` after PR #79.

## Credential separation

- Native MAX sessions remain JWTs and are validated against the session repository.
- OAuth access and refresh tokens remain opaque, random values stored as hashes.
- OIDC ID tokens are a separate RS256 JWT credential for OIDC clients; they are not API bearer tokens.
- Internal introspection is protected by the dedicated service-authentication contract.

## Refresh-token rotation

The refresh flow:
1. Loads the refresh token by its hash and checks client ownership.
2. Rejects expired idle/absolute lifetime and inactive user/business access.
3. Claims the existing refresh row with a conditional `updateMany` inside a transaction.
4. Creates the new access and refresh token rows in that same transaction.
5. On a failed claim, re-reads the row and distinguishes a recent concurrent rotation from an older reuse attempt.

The implementation uses a 5-second grace period (`REFRESH_ROTATION_GRACE_MS`). A token revoked within that interval is treated as a concurrent request and returns `REFRESH_TOKEN_ROTATED`; an older reuse attempt triggers family-wide revocation. This prevents a legitimate simultaneous request from revoking the winning session, but cannot distinguish a genuine concurrent request from an attacker replaying the old token during the grace interval.

Do not simply remove the grace period: concurrent clients could revoke valid sessions. A safer future approach would need a deliberate idempotency/replay contract, such as a short-lived, securely stored rotation result bound to the same client and token family, with careful protection against returning secrets to an unauthorized party. That requires design and compatibility tests before implementation.

## Revocation and introspection

- Refresh-token revocation revokes all active refresh tokens and access tokens in the same family.
- Access-token revocation targets the matching token and client.
- Introspection rejects missing, revoked, expired, inactive-user, and inactive-client access tokens.
- Business-scoped access additionally checks active business, verified business status, active membership, and active app connection.
- For tokens associated with a refresh family, introspection verifies a valid family member remains and updates the family's idle expiry.
- The introspection HTTP route requires internal service authentication. It is not an unauthenticated public endpoint.

## Authorization-code and client lifecycle

- The token endpoint supports authorization-code and refresh-token grants.
- Authorization-code approval is authenticated and rate-limited; authorization endpoints are rate-limited.
- Revocation is rate-limited and uses client credentials.
- Changing client redirect URIs, scopes, or confidential/public auth mode removes pending authorization codes and revokes that client's current access tokens, refresh tokens, and consents. This is an existing intentional security behavior; do not silently alter it.
- A separate test pass should verify one-time authorization-code consumption, PKCE enforcement, exact redirect URI binding, client-secret handling, and races between code redemption and revocation.

## Follow-up validation matrix

- Refresh replay inside the 5-second grace interval.
- Refresh replay outside the grace interval.
- Concurrent refresh where one request wins and the other receives the retryable conflict.
- Refresh at idle and absolute expiry boundaries.
- Refresh after user suspension, client deactivation, business suspension, membership removal, or app-connection revocation.
- Revocation racing with refresh and introspection.
- Introspection when the database is unavailable: propagate an operational error rather than returning `active: false`.
- Access-token revocation does not accidentally revoke unrelated client tokens; refresh-token revocation revokes the entire intended family.
- Authorization-code one-time use, PKCE, redirect URI, client authentication, and code-expiry cases.

## Compatibility and operational constraints

- This audit makes no runtime, schema, endpoint, client, token-format, key, or environment changes.
- Existing client IDs, secrets, redirect URIs, scopes, and token contracts must remain valid.
- Do not deploy, rotate keys, or invalidate existing sessions as part of this documentation-only review.
