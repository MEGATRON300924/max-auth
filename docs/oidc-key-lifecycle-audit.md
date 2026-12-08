# MAX Auth OIDC and Signing-Key Lifecycle Audit

Status: Code-review findings; no runtime changes in this document.
Reviewed against: `main` after PR #79.

## Existing endpoints and metadata

- `GET /.well-known/openid-configuration` is registered by the application.
- `GET /.well-known/jwks.json` is registered by the application.
- Discovery advertises RS256 ID-token signing, public subject identifiers, authorization-code and refresh-token grants, and S256 PKCE.
- Discovery's issuer comes from `OIDC_ISSUER`; endpoint URLs are constructed from `APP_URL`.
- ID tokens are signed with `OIDC_PRIVATE_KEY`, use `OIDC_ISSUER` as `iss`, the requesting OAuth client ID as `aud`, and `OIDC_KEY_ID` as `kid`.
- The JWKS endpoint exports the configured `OIDC_PUBLIC_KEY` and publishes one RSA signing key with the same configured key ID.

## Confirmed limitations

1. The current JWKS response contains one active key only. There is no observed key-set registry or old/new key overlap mechanism for zero-downtime rotation.
2. Production configuration checks require both private and public OIDC key values and require an HTTPS issuer, but the reviewed startup validation does not compare the public key's RSA modulus/exponent with the public component derived from the private key.
3. Issuer and public endpoint host are independently configurable. This is valid when deliberate, but the issuer in discovery must remain exactly consistent with the issuer claim embedded in issued ID tokens.
4. The default key ID is a static value. A future rotation must use a distinct key ID and retain the previous public key for at least the maximum lifetime of ID tokens signed by it, plus a clock-skew/cache safety margin.

## Recommended compatibility-safe sequence

1. Add tests that derive the public JWK from the private key and compare it with the configured public JWK; fail CI on mismatches without changing production settings.
2. Add contract tests asserting discovery issuer equals the ID-token issuer and that discovery's `jwks_uri` returns a key matching the configured `kid` and RS256 algorithm.
3. Design a key-set configuration that can publish current and retiring public keys simultaneously while signing only with the active private key.
4. Introduce rotation only after deployment configuration, consumer JWKS cache behavior, rollback, and retention windows are documented.
5. Keep the existing key and `kid` active until an explicitly approved rotation. Do not force clients to re-register or invalidate OAuth consents.

## Not changed

- No key material, issuer, key ID, token lifetime, endpoint, client configuration, or environment variable changed.
- No signing key was generated or rotated.
- No production deployment or token invalidation was initiated.
