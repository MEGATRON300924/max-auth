# MAX Auth Route Authentication Audit

Audit baseline: `main` after PR #82. This inventory is based on the mounted Express routers and route middleware in `src/routes/index.ts`. It records the credential boundary visible at the route layer; controller-level ownership, business membership, consent, scope, and resource checks remain mandatory.

## Mounted route inventory

| Mount | Public or token-based routes | Authenticated routes | Required credential / policy |
|---|---|---|---|
| `/auth` | Register, login, Google sign-in, email verification, password recovery/reset | Google connect, `/me`, send verification, password change, account deletion | Native session JWT for account operations; refresh cookie plus allowed-origin check; logout has CSRF protection |
| `/profile` | None | All routes | `authenticateProfile`: native session or introspected OAuth token with method-specific profile scopes |
| `/profile/avatar` | None | All routes | `authenticateProfile`; controller also checks upload ownership/permissions |
| `/devices` | None | All routes | Native session JWT; device/session ownership checked by controllers |
| `/security` | CSRF token | Audit logs and usage | Native session JWT for user data |
| `/mfa` | None | All routes | Native session JWT; sensitive actions rate-limited and code/password validated |
| `/connected-accounts` | Provider OAuth callbacks | All remaining routes | `authenticateConnectedAccounts`; native session or explicitly permitted MAX OAuth client/scope |
| `/oauth` | Authorization request, metadata, token, revocation, introspection, public client metadata and logo | Developer client management, connected-app list and consent management | Developer routes use `authenticateDeveloper`; token exchange validates client credentials, code, redirect URI and PKCE; introspection requires the MAX Auth service secret; user APIs validate opaque OAuth access tokens and scopes |
| `/webhooks` | None | All routes | Native session JWT; endpoint ownership checked by controller |
| `/status` | Public status | N/A | Public read-only status |
| `/admin/status` | None | All routes | `authenticateOAuthAdmin`; status updates additionally validate payload |
| `/admin` | None | All routes | Native session, active administrator, then explicit permission middleware per route |
| `/health` | Liveness, uptime and readiness probes | N/A | Public operational probes; readiness only reports dependency health |
| `/internal` | Sanitized diagnostics batch and Discord identity lookup use a service credential | All `/users/:userId/*` routes | Service token; user routes additionally require `x-max-user-id` to match the route user ID |
| `/businesses` | Public logo and token-based email verification | Remaining routes | Native session JWT; controller enforces business membership and role |
| `/family` | Parental-consent token lookup, approve and decline | Approve-with-account | Unpredictable, bounded-lifetime consent token; account-assisted approval additionally requires native session and guardian attestation |
| `/beta` | None | All routes | Native session JWT |
| `/notifications` | None | All routes | Native session JWT; notification ownership checked by controller |
| `/religion-preferences` | None | All routes | Native session or official MAX Chat OAuth client with profile scopes |
| `/subscriptions` | Plans (optional auth), callback and signed payment webhooks | Checkout, current subscription and cancellation | Native session for account actions; payment webhooks must validate provider signatures |
| `/family-shares` | None | All routes | Native session JWT; owner/member identity comes from the authenticated subject, not request body |
| `/partner-integrations` | Partner identity and partner account-link operations | User application/account-link operations; owner review operations | Partner credential on partner routes; native session for user routes; platform-owner guard for review routes |

## Credential separation

| Credential | Validation authority | Intended use |
|---|---|---|
| Native MAX session access JWT | `authenticate` plus persisted session lookup | First-party user sessions |
| OAuth opaque access token | `oauthService.introspect` plus scope/client/account checks | Registered OAuth client API access |
| OAuth refresh token | Hashed DB record, client binding, expiry and atomic rotation | Obtain a replacement OAuth access token |
| OIDC ID token | Relying-party verification of issuer, audience, signature, expiry and nonce | OIDC authentication assertion; never an API bearer token |
| Internal service token | Dedicated timing-safe service middleware | Trusted MAX service-to-service calls |
| Partner client ID/secret | Hashed credential, approved application, active business, expiry/revocation checks | Approved partner server-to-server operations |
| One-time consent/verification token | Purpose-specific stored hash and expiry checks | Narrowly scoped public callback or approval action |

## Security findings and hardening in this upgrade

- Administrator access now requires both `isAdmin` and `status === "ACTIVE"` at the shared `requireAdmin` guard.
- OAuth introspection now treats `expiresAt === now` as expired, matching refresh-token expiry semantics.
- OAuth introspection rechecks current business membership roles against privileged scopes: `business:manage` and `business:members:manage` require OWNER/ADMINISTRATOR; `business:apps:manage` requires OWNER/ADMINISTRATOR/DEVELOPER. A role downgrade therefore invalidates the affected access token immediately.
- Regression tests cover authorization-code exact redirect binding, expiry, PKCE verifier enforcement, atomic one-time claim, redemption races, inactive users, replay revocation, refresh-token grace/reuse boundaries, refresh expiry boundaries, and internal/partner credential checks.
- Native session validation remains centralized and includes revocation, idle expiry, absolute expiry, subject ownership and active-account status.
- Developer native sessions use the canonical native-session validity helper; developer OAuth access remains allowlisted and requires `developer:manage`.
- Developer OAuth introspection errors now propagate as infrastructure failures instead of being rewritten as generic invalid-token 401 responses.
- Internal service and partner credential failures remain distinct from database/infrastructure errors.

## Important boundaries not proven by route inventory alone

- Route middleware does not replace controller/service-level ownership and authorization checks. Business role checks, OAuth scope enforcement, consent checks, partner resource ownership and one-time-token purpose/expiry must be tested at the service boundary.
- MAX Chat, MAX Home, MAX Schools/Teachers, MAX Hotels and MAX Backend are separate repositories. Their end-to-end login, refresh, logout, suspension and plan-entitlement flows must be run against those consumers or a dedicated shared integration environment. MAX Auth unit tests alone cannot prove those external flows.
- Production staging, monitoring, secret configuration and rollback are operational tasks. Documentation and CI do not constitute production verification.
- No production key rotation, token/session invalidation, mass logout, schema migration or deployment is included in this audit.
