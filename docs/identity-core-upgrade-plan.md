# MAX Auth Identity Core Upgrade

Status: PR #82 is merged. PR #83 consolidates additional MAX Auth security regression coverage and targeted runtime hardenings. Its current head has passed CI; external MAX product verification remains outstanding.

## Compatibility and operational invariants

- Preserve existing OAuth client IDs, secrets, redirect URIs, scopes, consent records, endpoint paths and token contracts.
- Keep native MAX session JWTs, opaque OAuth access/refresh tokens, OIDC ID tokens, internal service credentials and partner credentials distinct.
- Keep RS256 as the OIDC ID-token signing algorithm and keep the currently configured active private key and `OIDC_KEY_ID` as the signing identity.
- Do not rotate production signing keys, issuer, key ID, revoke sessions/tokens, apply destructive migrations, or deploy production as part of this branch.
- Add retiring public keys to JWKS only when explicitly configured. The active private key remains the only signing key.

## Implemented in the consolidated branch

- Adds optional `OIDC_PREVIOUS_PUBLIC_KEYS` JSON configuration for retiring public keys.
- JWKS publishes the active public key plus configured retiring public keys with unique `kid` values and RSA/RS256 signing metadata.
- Retiring keys are public verification keys only; no old private key is loaded or used to sign new ID tokens.
- Rejects malformed JSON, duplicate key IDs, invalid PEM, incomplete RSA JWKs and non-RSA retiring keys. The HTTP JWKS endpoint preserves the existing 503 error contract for invalid/unconfigured key material.
- Adds JWKS overlap tests, including verifying a signature made by a retiring private key using its published public JWK.
- Adds discovery metadata contract tests for issuer, existing endpoint URLs, code flow, refresh grant, S256 PKCE and RS256.
- Existing key-pair validation from PR #81 continues to validate the active configured private/public key pair at startup.

## Rotation operating procedure (capability only; not an approval to rotate)

1. Generate and securely store a new RSA key pair outside the application.
2. Before changing the active key, deploy the new public key as a retiring/verification key only if needed for a staged transition; validate that all relying parties can consume multiple JWKS keys.
3. Configure the new active private/public pair and a new unique `OIDC_KEY_ID`; keep the former public key in `OIDC_PREVIOUS_PUBLIC_KEYS`.
4. Verify new ID tokens carry the new `kid`, and that old ID tokens remain verifiable from JWKS.
5. Retain the former public key for at least the maximum old ID-token lifetime plus relying-party JWKS cache lifetime and clock-skew margin.
6. Remove the former public key only after the retention window and consumer validation.
7. Maintain a rollback configuration that restores the previous active pair and key ID.

No production key generation, key swap, key removal or deployment is performed by this branch.

## Additional hardening in the follow-up consolidated upgrade

- The shared administrator guard now requires an active account as well as the administrator flag.
- Developer OAuth authentication preserves introspection infrastructure errors instead of misreporting them as invalid credentials.
- OAuth introspection revalidates current business roles against privileged business scopes so demoted members lose privileged access immediately.
- OAuth introspection rejects access tokens at the exact expiry boundary (`expiresAt <= now`).
- Added automated authorization-code tests for exact redirect URI binding, expiry, PKCE verifier enforcement, atomic single-use redemption, concurrent claim failure, inactive accounts and replay revocation.
- Added refresh-token replay tests for the concurrency grace window, stale replay family revocation, and token/idle/absolute expiry boundaries.
- Added internal service and partner credential middleware tests for valid credentials, mismatches, revoked/expired credentials, inactive partners and infrastructure-error propagation.
- Added a mounted-router authentication inventory in `docs/identity-core-route-audit.md`.
- Added source-level consumer contract checks for MAX Chat, MAX Home Backend, MAX Hotels and MAX Backend in `docs/max-ecosystem-auth-consumer-audit.md`.
- Added admin-permission, developer OAuth/native-session and OAuth admin client/scope regression tests.

## OAuth and session security coverage

Existing implementation and tests cover native JWT algorithm/claim validation, shared session revocation and idle/absolute expiry, developer/admin session checks, refresh rotation, family revocation, concurrent refresh handling and introspection. The OAuth lifecycle audit records remaining boundary cases for authorization-code one-time redemption, PKCE, redirect URI binding, refresh replay timing, expiry boundaries, inactive clients/accounts and revocation races.

This branch deliberately avoids changing OAuth runtime semantics without targeted test evidence. Authorization-code consumption already uses a conditional database update inside a transaction; PKCE uses S256; redirect URIs are checked against the registered client list and exact stored URI. Any further runtime change must preserve these contracts.

## Route credential matrix

Credential classes and router-level contracts are recorded in `docs/authentication-route-contract.md`. Route authentication remains explicit:
- Native session JWT: first-party account/session routes.
- OAuth opaque access token: registered client APIs through introspection and scope checks.
- OIDC ID token: relying-party authentication assertion, not an API bearer token.
- Internal service token: trusted service-to-service endpoints only.
- Partner client ID/secret: approved partner integrations only.

No broadening of credential acceptance is permitted. A full end-to-end route test requires exercising each route's own service/database dependencies; this branch does not claim that static route inspection alone proves every route secure.

## Cross-application compatibility

MAX Auth can validate its own protocol metadata, token and middleware contracts in this repository. End-to-end tests for MAX Chat, MAX Home, MAX Schools/Teachers, MAX Hotels and MAX Backend require those repositories and their test/deployment environments. The required integration matrix is documented; no external product test is reported as passed unless it is actually run against that product.

Required consumer checks:
- Existing OAuth client IDs and secrets still authenticate.
- Existing redirect URIs and scopes still pass.
- Authorization code + PKCE and refresh flows complete without re-registration.
- Consumers validate ID-token issuer, audience, signature and nonce. MAX Hotels currently omits a nonce in its authorization request; this remains a consumer-side follow-up.
- Consumers correctly refresh JWKS when an unknown `kid` appears and tolerate overlapping keys.
- Logout/revocation and account status changes propagate as expected.

## Rollout and rollback

- CI run #48123318633 passed on PR #83 head `f4acbd5338989bb471babaee9ee80a4d3ec0b946`: TypeScript build, 145 Jest tests, critical-dependency audit threshold and production high-risk audit threshold all passed. The audit still reports 30 moderate findings in the full dependency tree and 3 moderate findings in production dependencies; these are below the configured CI failure thresholds. The workflow does not currently run ESLint, so lint is not claimed as verified.
- Verify discovery and JWKS from the deployed staging URL before production.
- Monitor authentication failures, invalid-token reasons, refresh conflicts, OIDC signature failures and JWKS fetch errors using request IDs and safe reason codes. Never log tokens or key material.
- Deploy additively and retain the previous application release/configuration for rollback.
- No production deployment, schema migration, mass logout, token revocation or key rotation is authorized by this work.
