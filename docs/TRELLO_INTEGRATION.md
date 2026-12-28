# Trello integration setup

MAX Auth uses Trello's confidential OAuth 2.0 authorization-code flow with PKCE. This is Trello's recommended flow for user-facing apps that have a backend. MAX Auth exchanges authorization codes server-side, encrypts user tokens at rest, and keeps all provider credentials out of MAX Backend and MAX Chat.

## Required MAX Auth environment variables

- `TRELLO_CLIENT_ID`: OAuth 2.0 client ID from the Trello app's OAuth 2.0 settings.
- `TRELLO_CLIENT_SECRET`: confidential-client secret. Keep it only in MAX Auth.
- `TRELLO_REDIRECT_URI`: `https://auth.max-ai.name.ng/api/v1/integrations/trello/callback`. It must exactly match a callback URL configured in Trello.
- `TRELLO_TOKEN_ENCRYPTION_KEY`: unique cryptographically random secret (at least 32 bytes) used to encrypt access and rotating refresh tokens.

## Trello OAuth 2.0 app configuration

1. Open the Trello app administration page and select the MAX app.
2. Open the **OAuth 2.0** tab and configure the app as a **Confidential** client.
3. Add this callback URL exactly: `https://auth.max-ai.name.ng/api/v1/integrations/trello/callback`.
4. Enable these scopes in the Trello OAuth 2.0 client configuration:
   - `read:member:trello`
   - `read:board:trello`
   - `write:board:trello`
5. Add the client ID, client secret, callback URL and token encryption key to the MAX Auth Render environment.
6. Deploy MAX Auth and run the Trello provider migration.

MAX requests `offline_access` during authorization to receive a rotating refresh token. This special scope is requested in the authorization URL and does not need to be enabled in the Trello scope configuration.

## OAuth and token lifecycle

- OAuth state is random, one-time, hashed in the database and expires after ten minutes.
- PKCE uses S256; the verifier is encrypted and stored server-side.
- The callback is hosted on MAX Auth and bound to the browser using the short-lived HttpOnly MAX Auth cookie.
- Authorization codes are exchanged server-side at Atlassian's OAuth token endpoint.
- Access and refresh tokens are encrypted with AES-256-GCM.
- Access tokens are refreshed before expiry. Trello rotates refresh tokens on each refresh; refresh tokens expire after 90 days of inactivity. MAX atomically replaces each refresh token and handles concurrent refresh attempts.
- If a refresh token is expired or rejected, the connection is marked reconnect-required.
- Unlinking removes the stored local credentials. Users can also revoke the app's authorization from their Atlassian account's connected-app settings.

## Permissions

- Read operations use `read:member:trello` and `read:board:trello`.
- Card creation, edits and comments use `write:board:trello`.
- MAX Backend requires explicit confirmation before creating, editing, commenting on or archiving cards.
