# MAX Auth Authentication Route Contract

Audit baseline: `main` after PR #76.
Branch: `upgrade/auth-route-contract-audit`.

This document records observed middleware contracts. It is not permission to broaden token acceptance. Route ownership and scope policy must remain explicit.

## Credential classes

| Credential | Validation authority | Intended use |
|---|---|---|
| Native MAX session access JWT | `authenticate` + session repository | First-party user sessions |
| Opaque OAuth access token | `oauthService.introspect` | Registered OAuth client access |
| Internal service token | Dedicated internal-service middleware | Trusted MAX service-to-service calls |
| Partner client ID + secret | `authenticatePartner` + stored hash/status checks | Approved partner server-to-server calls |
| OIDC ID token | Relying-party OIDC validation using issuer/JWKS/audience/nonce | Authentication assertion; never an API bearer token |

## Confirmed route and middleware contracts

| Mount | Observed protection | Credential policy |
|---|---|---|
| `/auth` | Per-route | Login/register/public verification public; `/me`, password change, account deletion and Google connect use native session auth; refresh uses refresh cookie + allowed-origin protection |
| `/profile` | `authenticateProfile` router-wide | Native session JWT or OAuth opaque token; OAuth GET requires profile read scope, writes require `profile:write` |
| `/connected-accounts` | Callback routes public before router middleware; remaining routes use `authenticateConnectedAccounts` | Native session JWT or official MAX Chat OAuth client with connected-apps read scope; mutations require profile:write |
| `/religion-preferences` | `authenticateReligionPreference` router-wide | Native session JWT or official MAX Chat OAuth client with profile scopes |
| `/businesses` | Public logo/verification endpoints before `authenticate`; private routes behind native middleware | Native session JWT |
| `/oauth` | Per-route | Developer management uses `authenticateDeveloper`; public OAuth protocol endpoints are separately protected by client authentication, authorization codes, token validation or introspection as applicable |
| `/partner-integrations` | Dedicated partner middleware on partner operations | Partner client ID/secret, approved application, active business, expiry and revocation checks |
| `/internal` | Dedicated service middleware | Internal service credential; not end-user OAuth |
| `/devices`, `/security`, `/mfa`, `/notifications`, `/subscriptions`, `/family`, `/family-shares`, `/admin`, `/beta`, `/webhooks`, `/status`, `/health` | Individual route/mount middleware must be confirmed against each route file | Do not infer a policy from mount name; complete per-route inventory before changing behavior |

## Findings requiring follow-up

1. `authenticateDeveloper` native-session branch checks revocation, regular expiry, user ownership and active account status, but does not currently check `absoluteExpiresAt`. The standard `authenticate` middleware does. Aligning this check is a targeted consistency fix; preserve developer OAuth client allowlisting and `developer:manage` scope requirements.
2. `authenticateDeveloper` uses a native-session check separate from `authenticate`. Prefer reuse of the canonical session validation helper to prevent future drift, while retaining the explicit OAuth developer-client path.
3. The profile, religion-preference and connected-account middleware distinguish JWT from opaque OAuth tokens by token segment count. This is a format discriminator, not proof of validity; the selected validator must continue to perform full verification/introspection.
4. `optionalAuthenticate` validates a native JWT cryptographically but does not load the session or check account status. Every use must be reviewed to ensure it is only used for optional personalization and never grants access or authorizes a mutation.
5. The route inventory is not complete until all route files and router-level middleware have been enumerated, including MFA, devices, family, subscriptions, admin and webhooks.
6. OAuth introspection/database errors must remain distinguishable from inactive/invalid tokens. Do not convert infrastructure failures into a generic 401.
7. Never log bearer tokens, refresh tokens, service secrets, or partner secrets. Diagnostics should use request IDs and safe reason codes.

## Required test matrix before broad rollout

- Native access JWT: valid, expired, wrong issuer, wrong audience, wrong algorithm, malformed claims, revoked session, idle expiry, absolute expiry, inactive user.
- OAuth opaque token: active, expired, revoked, inactive client, revoked consent, missing scope, wrong client, inactive user.
- Developer endpoints: official client + required scope; unapproved client; missing scope; native session expired by absolute timeout.
- Partner endpoints: valid credential; wrong secret; revoked/expired credential; unapproved application; inactive business; infrastructure failure.
- Public protocol routes: authorization-code + PKCE, invalid redirect URI, invalid state, code replay, refresh rotation, reuse detection, token revocation.
- Optional authentication: invalid credentials never grant access or mutate state.
- Cross-app contract: existing client ID, secret, redirect URI, scopes, authorization code and refresh-token flow remain functional.

## Compatibility constraints

- No client IDs, client secrets, redirect URIs, consent records, scopes, endpoint paths or payload contracts are to be recreated or changed for this audit.
- Native session JWTs, opaque OAuth access tokens, OIDC ID tokens and service credentials remain distinct.
- No database migration, signing-key rotation, mass logout or production deployment is included in this audit branch.


## Consolidated-upgrade verification status

The router mount inventory is defined in `src/routes/index.ts`; each route module applies its own middleware and some modules mix public callbacks with authenticated handlers. The table above is a credential-contract summary, not a claim that every individual handler has a complete automated authorization test.

The consolidated upgrade must retain these invariants while expanding test coverage:
- Native session validation includes signature/claim validation plus persisted session revocation, idle expiry, absolute expiry, user ownership and active-account checks.
- OAuth access tokens are opaque and must be introspected; never treat an OIDC ID token as an API access token.
- Developer OAuth paths retain the developer client allowlist and `developer:manage` scope.
- Admin paths retain explicit active-admin and permission checks.
- Partner credentials retain approval, active-business, expiry, revocation and timing-safe secret checks.
- Internal service credentials remain separate and must bind the requested user context where the route contract requires it.
- Public callbacks and one-time token links remain narrowly scoped to their callback/token validation; they must not become generally authenticated APIs.

External consumer verification is tracked separately because MAX Chat, MAX Home, MAX Schools/Teachers, MAX Hotels and MAX Backend are separate repositories. Do not label those checks passed from this repository's CI alone.
