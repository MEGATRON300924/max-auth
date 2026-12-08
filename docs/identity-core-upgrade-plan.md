# MAX Auth Identity Core Upgrade

Status: Native-session hardening is merged; route and OAuth lifecycle audits are documented; OIDC key lifecycle review is in progress.
Base: `main`

## Non-negotiable compatibility requirements

- Preserve existing OAuth client IDs, client secrets, redirect URIs, consent records, and registered clients.
- Preserve current authorization-code + PKCE and refresh-token grant contracts.
- Preserve native MAX Auth session JWTs and opaque OAuth access tokens as distinct credential types.
- Do not accept every credential type on every route. Each route must declare its accepted credential type and required scopes.
- Do not rotate production signing secrets, mass-revoke tokens, force sign-outs, or run destructive migrations as part of this upgrade.
- Maintain backward verification support for already-issued credentials during any signing-key transition.
- Deploy additively, validate with first-party and third-party client tests, then retire legacy behavior only after measured adoption.

## Confirmed existing implementation

- Native first-party access and refresh tokens are JWTs signed with separate HMAC secrets. The existing algorithm is HS256 and is now explicitly pinned in signing and verification.
- Native access-token middleware verifies the JWT and then checks the associated database session, idle expiry, absolute expiry, user ownership, revocation state, and active account status through a shared validator.
- OAuth access tokens are opaque database-backed values and are validated by OAuth introspection.
- OIDC ID tokens are RS256-signed using `OIDC_PRIVATE_KEY`, with a configured key ID.
- OIDC discovery and `/.well-known/jwks.json` endpoints already exist and publish the configured RS256 public key.
- Some protected routes intentionally accept both native session JWTs and opaque OAuth access tokens through dedicated middleware. Other routes are intentionally native-session-only.
- Internal service credentials and approved partner credentials use separate authentication mechanisms.

## Completed implementation

### Phase 1 — Native JWT verification hardening

Merged PR #76:
- Explicitly pins the existing native JWT algorithm to HS256.
- Validates required access/refresh claims and expected types.
- Adds regression tests for unsupported algorithms and malformed claims.
- Does not change token formats, claims contract, secrets, issuer, audience, lifetimes, or endpoints.

### Phase 2 — Shared native-session validation

Merged PR #78:
- Adds a canonical validator for revocation, idle expiry, absolute expiry, subject/session ownership, and active account status.
- Uses it in native session and developer authentication.
- Preserves OAuth opaque-token introspection and developer-client/scope restrictions.

Merged PR #79:
- Uses the same canonical validator for OAuth admin diagnostics native sessions.
- Prevents a native-session database lookup failure from falling through to opaque OAuth introspection.
- Preserves admin client, scope, and permission checks.

Route audit observations:
- Native-only routes should continue to use the shared `authenticate` middleware.
- Profile, connected-account, and religion-preference OAuth paths have dedicated client/scope gates and delegate native JWTs to `authenticate`.
- Partner credentials are validated separately, including revocation, expiry, approval, active business status, and timing-safe secret comparison.
- Internal service authentication remains separate from end-user authentication.
- Subscription plan listing uses optional authentication only for user-aware presentation/pricing; checkout and account actions require authentication.
- Parental-consent token links are intentionally public, token-validated workflows; account-based approval additionally requires authentication.
- Remaining route inventory and route-level credential-matrix tests are still required. This is not a claim that every route has been exhaustively verified.

## Phase 3 — OIDC and key lifecycle (audit findings)

- Discovery is served at `/.well-known/openid-configuration`; JWKS is served at `/.well-known/jwks.json`.
- Discovery advertises RS256 ID-token signing, the configured issuer, authorization/token/userinfo/JWKS endpoints, authorization-code and refresh grants, and S256 PKCE.
- ID tokens are signed with `OIDC_PRIVATE_KEY`, use `OIDC_ISSUER` as issuer, the OAuth client ID as audience, and `OIDC_KEY_ID` as `kid`.
- JWKS currently publishes exactly one RSA public key using the configured `OIDC_KEY_ID`. There is no multi-key overlap/rotation mechanism in the reviewed implementation.
- Production startup requires both OIDC key environment variables and an HTTPS issuer, but the reviewed startup validation does not establish that the configured public key matches the private signing key. A mismatch could allow issuance to succeed while external verification fails.
- `OIDC_ISSUER` and `APP_URL` are independently configurable. Keep issuer metadata and the ID-token `iss` claim identical; endpoint URLs must continue to point to the intended public auth host.
- Next: add non-destructive key-pair consistency tests, discovery/JWKS contract tests, and a documented multi-key overlap design. Do not change the production key, issuer, key ID, or JWKS shape until existing consumers and rollout requirements are validated.

## Phase 4 — Session and OAuth lifecycle (audit findings)

- OAuth refresh tokens rotate to a new opaque refresh token and access token using a conditional database update inside a transaction.
- Refresh tokens carry idle and absolute expiry values; refresh checks expiry, active user status, and business membership/connection eligibility when business-scoped.
- Reuse detection revokes the refresh-token family and associated access tokens when a previously rotated token is presented outside the short concurrency grace window.
- The current concurrency grace is 5 seconds. A replay inside this window is treated as a concurrent rotation and receives a retryable conflict rather than triggering family revocation. This is a deliberate availability/security trade-off; a future design should consider safe idempotent replay handling before changing it.
- Revoking a refresh token revokes its refresh family and associated access tokens. Revoking an access token revokes that token for the requesting client.
- Introspection checks access-token expiry/revocation, active user and client, and business context eligibility. For refresh-family tokens, it also checks for a currently valid family member and advances the family's idle expiry.
- OAuth introspection endpoint is restricted to internal service authentication; the token endpoint supports authorization-code and refresh-token grants; revocation uses client authentication.
- Existing tests cover concurrent refresh rotation, successful refresh/introspection, family revocation, and inactive refresh families.
- Additional tests are still needed for replay just inside/outside the grace boundary, expired idle/absolute limits, inactive clients/accounts, revocation races, and transient database failures.
- No refresh-token behavior was changed during this audit.

## Phase 5 — Ecosystem compatibility and rollout

- Test MAX Chat, MAX Home, MAX Schools/Teachers, MAX Hotels, MAX Backend, developer integrations, and representative third-party OAuth clients.
- Validate existing client IDs, secrets, redirect URIs, scopes, and refresh flows without re-registration.
- Release behind additive compatibility behavior, monitor auth failures and refresh outcomes, and maintain a rollback path.
- Only remove legacy paths after telemetry and explicit migration evidence show they are unused.

## Operational status

- PR #76, #78, and #79 are merged into `main`.
- PR #80 contains documentation-only route, OAuth lifecycle, and OIDC audit findings; it remains open pending review.
- No production environment variables changed by these PRs.
- No signing keys rotated.
- No sessions or tokens mass-revoked by these PRs.
- No database migrations applied by these PRs.
- No production deployment initiated by these PRs.
