# MAX Ecosystem Authentication Consumer Contract Audit

Review date: 2026-12-08. This document records source-level compatibility checks against the consumer repositories available during the identity-core upgrade. It is not a substitute for live staging verification.

## MAX Chat

Repository: `MEGATRON300924/max-chat`

Observed integration:
- Uses the official MAX Chat OAuth client ID `max_client_OHnbfpb_bEfwe1z9`.
- Authorization uses `openid profile email account:read profile:write memory:read memory:write connected-apps:read offline_access`.
- Uses authorization-code flow with PKCE through the MAX Auth authorization and token endpoints.
- Token exchange and refresh are proxied through `/api/max-auth/token`; the refresh token is stored in an HttpOnly, SameSite=Strict cookie.
- The BFF sends `application/x-www-form-urlencoded` to `/api/v1/oauth/token`; MAX Auth parses URL-encoded bodies in `src/app.ts`.
- Userinfo is fetched with the OAuth access token. The access-token refresh route is intentionally excluded from the generic 401 retry wrapper.

Contract checks:
- Keep the client ID, redirect URI, existing scopes, token endpoint and userinfo endpoint stable.
- Preserve URL-encoded token request support and return the standard `access_token`, `expires_in`, optional `refresh_token` and optional `id_token` fields.
- Keep public-client PKCE enforcement.

## MAX Home

Repository: `MEGATRON300924/max-home-backend`

Observed integration:
- Calls `GET /api/v1/oauth/userinfo` with the user's OAuth bearer token.
- Requires the response to contain a UUID identity in `sub`, `id`, or `user_id`; it maps OIDC profile claims such as `preferred_username`, `name`, and `picture`.
- Caches successful userinfo responses by a one-way hash of the access token for 30 seconds and coalesces in-flight requests.

Contract checks:
- Userinfo requires `openid`; profile claims are scope-dependent.
- Do not change the subject identifier away from the stable MAX Auth user UUID.
- Userinfo must continue to return standard OIDC claims directly, not only an application-specific wrapper.
- The consumer's 30-second positive cache means revocation/account-status propagation can be delayed by up to that cache TTL; staging should explicitly verify the accepted propagation window.

## MAX Hotels

Repository: `MEGATRON300924/max-hotel-frontend`

Observed integration:
- Uses authorization-code flow with S256 PKCE and a state cookie.
- Requests `openid profile email offline_access`; business selection additionally requests `business:read business:apps:manage`.
- Exchanges authorization codes and refresh tokens using URL-encoded requests.
- Validates ID-token RS256 signature against discovery/JWKS, issuer, audience/authorized party, subject, expiration and issued-at claims.
- Uses `/api/v1/oauth/business-context` to confirm the selected business and user before establishing the hotel session.
- Uses the revocation endpoint for invalid ID-token cleanup and session revocation.

Contract checks:
- Keep discovery issuer/JWKS and ID-token RS256 metadata consistent.
- Preserve business-context response fields and wrapper shape.
- Keep business app-management scopes subject to live membership, role, business verification and app-connection checks.
- The consumer currently does not send an OIDC nonce in its authorization request; this is a consumer-side hardening opportunity and should be addressed in the MAX Hotels repository before treating its OIDC validation as fully hardened.

## MAX Backend

Repository: `MEGATRON300924/max-backend`

Observed integration:
- Validates OAuth access tokens through `POST /api/v1/oauth/introspect` using `X-MAX-Service-Token` and a JSON `token` body.
- Uses `X-MAX-Auth-Service-Token` plus `X-MAX-User-Id` for user-scoped `/api/v1/internal/users/:userId/*` requests.
- Maps introspection's `active`, `client_id`, `user`, `scopes`, business context and expiry fields into its authenticated principal.

Contract checks:
- Keep the introspection service header and JSON request/response contract stable.
- Keep internal user-context binding: the service header's user ID must exactly match the route's user ID.
- Do not accept OIDC ID tokens or native session JWTs as substitutes for opaque OAuth API access tokens.

## MAX AI Schools / Teachers

No verified school/teacher consumer repository or live staging integration was exercised as part of this repository audit. The `schoolassessment` repository available during review is a separate C++ clinic/appointment project, so it is not treated as evidence of MAX AI Schools integration. The actual Schools/Teachers repositories and staging credentials must be identified before a real integration run can be claimed.

## Verification status

- Source-level contract review: completed for MAX Chat, MAX Home Backend, MAX Hotels and MAX Backend.
- MAX Auth unit/regression tests: run by the PR CI.
- Live consumer login/refresh/logout/suspension/role-change tests: not run.
- Schools/Teachers consumer: not verified.
- Production deployment, key rotation and forced logout: not performed.

Do not treat this document as proof that every external application has passed an end-to-end test.
