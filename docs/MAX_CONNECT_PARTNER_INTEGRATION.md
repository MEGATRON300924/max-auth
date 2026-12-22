# MAX Connect Partner Integration Contract

MAX Connect lets MAX AI discover a verified partner service and, after explicit user confirmation, provision or link a customer account through the partner's HTTPS connector.

## Approval and scopes

A partner must have an active, verified MAX Business and an approved MAX Partner Integration Application. Request only the permissions required:

- `partner.services.read` — allow MAX to discover the partner's listed services.
- `partner.accounts.provision` — allow MAX to create or link a customer account.
- `partner.actions.execute` — reserved for partner actions that MAX may execute after separate user confirmation.

MAX Auth remains the identity provider. Partner approval is not user consent: MAX AI must obtain an explicit confirmation for each account-provisioning action.

## Connector endpoint

The partner configures a public HTTPS `connectorBaseUrl` in its MAX Partner Integration Application and implements:

`POST {connectorBaseUrl}/max-connect/accounts/provision`

Headers:

- `Authorization: Bearer <short-lived MAX-signed JWT>`
- `Idempotency-Key: <stable SHA-256 idempotency key>`
- `Content-Type: application/json`

Example request:

```json
{
  "version": 1,
  "idempotencyKey": "sha256-value",
  "user": {
    "maxUserId": "MAX user subject",
    "displayName": "User-approved display name"
  }
}
```

The partner must verify the JWT signature with the MAX Auth JWKS endpoint, verify issuer, audience (the partner's MAX business ID), expiry, `purpose=max_connect_account_provision`, `scope=partner.accounts.provision`, and the application ID. The JWT is RS256-signed and expires after 60 seconds. Treat `jti` as single-use and enforce the idempotency key atomically.

The partner must not use this endpoint to place orders, charge payment methods, or perform unrelated actions. Provisioning is only account creation or returning an already-existing account owned by the same customer.

Successful response:

```json
{
  "data": {
    "partnerCustomerId": "stable-partner-customer-id",
    "externalAccountId": "optional-partner-account-id",
    "outcome": "created"
  }
}
```

Use `outcome=existing` when the account already exists. Return stable identifiers; do not return passwords, API keys, payment credentials, or other secrets. MAX Auth records the resulting account link only after the connector returns a valid successful response.

## Discovery and account-link management

MAX Backend uses service-authenticated MAX Auth internal endpoints to list approved services, request a short-lived provisioning assertion, and record the resulting account link. These endpoints are not public partner endpoints and must never be called directly by a browser.

Users can review and revoke linked partner accounts through MAX Account. Revocation removes the active MAX account link; the partner must also support unlink/deprovision notifications in a future lifecycle extension.

## OAuth for partner-owned applications

Partners that also offer their own customer-facing sign-in may use the partner OAuth client created during approval. Partner OAuth clients are confidential and are issued the `offline_access` scope. Authorization-code exchange returns an access token and refresh token.

Refresh:

```http
POST /api/v1/oauth/token
Content-Type: application/x-www-form-urlencoded
Authorization: Basic <client credentials>

grant_type=refresh_token&refresh_token=<current-refresh-token>
```

MAX Auth rotates refresh tokens on every successful refresh. Persist the newest refresh token securely and atomically; discard the previous token. Never place refresh tokens in browser local storage or expose them to MAX Chat. If concurrent refreshes produce `REFRESH_TOKEN_ROTATED`, retry using the winning request's newly returned token. Reuse outside the concurrency grace window revokes the refresh-token family.

First-party MAX applications are different: MAX Chat and other MAX products continue using the shared HttpOnly MAX Auth cookie session. They must not use partner OAuth refresh tokens as their product session.

## Security requirements

- HTTPS only; no private, loopback, link-local, or IP-literal connector hosts.
- Enforce idempotency and replay protection for provisioning assertions.
- Do not create duplicate accounts on retries.
- Do not request or transmit a password, payment data, delivery address, phone number, or email unless a separate explicit scope and user flow is implemented.
- Require separate user confirmation for purchases and other consequential partner actions.
- Keep connector credentials and OAuth client secrets server-side; store only hashes at MAX Auth.
- Log partner application ID, MAX user ID, idempotency key, and outcome without logging bearer tokens or personal payloads.
