# Trello integration setup

MAX Auth uses Trello's token authorization route. The Trello API key identifies the MAX Power-Up; each user separately approves MAX and receives a private, user-scoped token. MAX Auth encrypts that token at rest and never returns it to MAX Backend or MAX Chat.

## Required MAX Auth environment variables

- `TRELLO_API_KEY`: the API key from the MAX Power-Up's Trello Auth settings.
- `TRELLO_TOKEN_ENCRYPTION_KEY`: a unique, random secret of at least 32 bytes used to encrypt user tokens.

The user token is requested with `read,write` scopes and a 30-day expiry. MAX does not request the Trello `account` scope because it is not needed for board and card operations. There is no refresh token for this authorization flow; MAX marks an expired/revoked token as reconnect-required.

## Trello Power-Up configuration

1. Create or open the MAX Power-Up in Trello's Power-Up administration.
2. Generate an API key in the Trello Auth settings.
3. Add the allowed origin `https://myaccount.max-ai.name.ng`.
4. Add the API key and a unique encryption key to the MAX Auth Render environment.
5. Deploy MAX Auth and run the Trello provider migration.

The return page is `https://myaccount.max-ai.name.ng/connected-apps/trello/callback`. Trello returns the token in the URL fragment; the callback removes the fragment from browser history immediately and posts the token over the authenticated, browser-bound MAX Auth session. The callback origin must match a Trello allowed origin.

For local development, add the local account-dashboard origin to the Power-Up's allowed origins and configure the local MAX Auth frontend URL accordingly.

## Security and lifecycle

- OAuth state is random, one-time, hashed in the database and expires after ten minutes.
- The callback is bound to the browser using the existing short-lived HttpOnly MAX Auth cookie.
- Trello tokens are encrypted with AES-256-GCM and scoped to the MAX user.
- The API key is server configuration; user tokens are never placed in MAX Backend configuration.
- Read operations are entitlement-checked. Mutations require WRITE; archiving requires EXECUTE and MAX Backend confirmation.
- Unlinking revokes the token with Trello before deleting the local connected-account record.
