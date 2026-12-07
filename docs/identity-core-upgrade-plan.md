# MAX Auth Identity Core Upgrade

Status: Phase 0 audit completed; Phase 1 compatibility hardening in progress.
Branch: `upgrade/max-auth-core-2026-12`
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

- Native first-party access and refresh tokens are JWTs signed with separate HMAC secrets. The current `jsonwebtoken` calls use the library default signing algorithm (HS256); verification currently pins issuer and audience but does not explicitly pin an algorithm allowlist.
- Native access-token middleware verifies the JWT and then checks the associated database session, expiry, user ownership, and active account status.
- OAuth access tokens are opaque database-backed values and are validated by OAuth introspection.
- OAuth routes expose authorization, token, revocation, introspection, and userinfo endpoints.
- OIDC ID tokens are already signed with RS256 using `OIDC_PRIVATE_KEY`, with a configured key ID.
- OIDC discovery and `/.well-known/jwks.json` endpoints already exist and publish the configured RS256 public key.
- Some protected routes intentionally accept both native session JWTs and opaque OAuth access tokens through dedicated middleware. Other routes are intentionally native-session-only.
- MAX Auth has separate service-token authentication for internal service calls.

## Phase 1 — Safe token verification hardening

- Explicitly pin the existing native JWT algorithm to HS256 for both signing and verification.
- Validate required token claims and expected claim types without changing the current token payload contract.
- Add tests proving unsupported algorithms and malformed claims are rejected.
- Keep current secrets, issuer, audience, token lifetimes, and token format unchanged.
- No database migration required.

## Phase 2 — Authentication contract audit

- Inventory every protected route and middleware.
- Record whether it accepts native session JWTs, opaque OAuth access tokens, internal service credentials, partner credentials, or a deliberate combination.
- Verify session expiry, idle expiry, absolute expiry, account status, client status, refresh-family state, and OAuth scopes consistently.
- Add route-level integration tests for the allowed credential matrix.
- Keep authorization separate from authentication: identity validation first, scopes/roles/tenant checks second.

## Phase 3 — OIDC and key lifecycle

- Verify discovery metadata, issuer consistency, JWKS output, key ID handling, and ID-token claims.
- Design additive multi-key JWKS publication and key rotation. Retain old public keys until all tokens signed by them have expired.
- Never treat an OIDC ID token as an API access token.
- Do not change the current OIDC signing key or issuer during the compatibility phase.

## Phase 4 — Session and OAuth lifecycle

- Review refresh-token rotation, concurrency, reuse detection, family revocation, idle/absolute expiry, and account suspension behavior.
- Keep opaque OAuth access tokens and native session JWTs separate unless a deliberate versioned contract is introduced.
- Add observability with stable internal reason codes and request IDs; never log raw tokens, client secrets, or refresh tokens.
- Ensure transient database/network failures are not misreported as invalid credentials.

## Phase 5 — Ecosystem compatibility and rollout

- Test MAX Chat, MAX Home, MAX Schools/Teachers, MAX Hotels, MAX Backend, developer integrations, and representative third-party OAuth clients.
- Validate existing client IDs, secrets, redirect URIs, scopes, and refresh flows without re-registration.
- Release behind additive compatibility behavior, monitor auth failures and refresh outcomes, and maintain a rollback path.
- Only remove legacy paths after telemetry and explicit migration evidence show they are unused.

## Operational status

- No production environment variables changed.
- No signing keys rotated.
- No sessions or tokens revoked by this upgrade.
- No database migrations applied.
- No production deployment initiated by this branch.
