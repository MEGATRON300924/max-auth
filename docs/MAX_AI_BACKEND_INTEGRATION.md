# MAX AI Backend integration contract

MAX Auth remains the identity, OAuth, connected-account, and credential boundary. The future MAX AI Backend owns the AI model/brain and can use the internal service bridge for personalization state.

## Service authentication

MAX AI Backend -> MAX Auth internal requests use:

- `X-MAX-Auth-Service-Token: <MAX_AUTH_SERVICE_TOKEN>`
- `X-MAX-User-Id: <user UUID>`

The service token must never be exposed to the MAX AI app or browser.

## Personalization endpoints

Base path:

`/api/v1/internal`

### Get personalization snapshot

`GET /users/:userId/personalization`

Returns:
- stable MAX user identity fields needed for personalization
- AI profile: interests, preferences, languages, connected-service signals, memory metadata
- connected provider metadata and granted scopes
- token expiry metadata

It never returns access tokens or refresh tokens.

### Update personalization profile

`PATCH /users/:userId/personalization`

Supported JSON fields:
- `interests`
- `preferences`
- `languages`
- `connectedServices`
- `memoryMetadata`

### Update one provider's derived signals

`PATCH /users/:userId/personalization/services/:provider`

Use this for normalized signals such as Spotify music preferences or YouTube interests. Do not store provider access/refresh tokens in the AI profile.

## OAuth boundary

The MAX AI app should initiate connected-service authorization. MAX Auth handles the OAuth callback and encrypted provider credentials. The browser should never receive provider refresh tokens or the MAX Auth service token.

## Current personalization-ready scopes

Google includes YouTube readonly access in addition to the existing Google Workspace scopes.

Spotify now requests:
- `user-top-read`
- `user-read-recently-played`
- `user-read-currently-playing`
- `user-read-playback-state`
- `user-modify-playback-state`
- `user-library-read`
- `playlist-read-private`

Existing Spotify users will need to reconnect Spotify to grant newly added permissions.

## Notion service bridge

MAX Backend can use the connected user's Notion workspace through the service-authenticated internal bridge. MAX Auth remains the only component that decrypts and uses the Notion OAuth credential.

All routes are under `/internal/users/:userId/notion` and require the existing MAX service authentication headers:
- `GET /me`
- `POST /search`
- `GET /pages/:pageId`
- `GET /blocks/:blockId/children`
- `POST /blocks/:blockId/children`
- `PATCH /blocks/:blockId`
- `POST /pages`
- `PATCH /pages/:pageId`
- `POST /data-sources/:dataSourceId/query`

Read operations enforce the user's Notion READ entitlement; page creation, page updates and block writes enforce WRITE entitlement inside MAX Auth. The bridge does not return OAuth tokens to MAX Backend. Notion only returns resources the user made accessible to the integration during installation.

## Google Maps

Google Maps is not an OAuth connected-account scope. Maps Platform access/billing should be handled by the service that performs Maps/Places requests, with usage controls. MAX Auth should not store a Maps API key in user connected-account records.

## Security boundary

Raw third-party credentials stay encrypted in MAX Auth. MAX AI Backend receives only the user-scoped data or derived personalization signals it needs. This keeps the AI layer independent of OAuth token storage and provider credential management.


## Google service bridge

All Google data access intended for MAX AI Backend is exposed under the same authenticated `/internal` boundary. The backend must send both service headers for every request.

### Calendar
- `GET /users/:userId/google/calendar`
- `GET /users/:userId/google/calendar/events`
- `POST /users/:userId/google/calendar/events`
- `PATCH /users/:userId/google/calendar/events/:eventId`
- `DELETE /users/:userId/google/calendar/events/:eventId`

### Drive
- `GET /users/:userId/google/drive/files`
- `GET /users/:userId/google/drive/files/:fileId`
- `POST /users/:userId/google/drive/files`
- `PATCH /users/:userId/google/drive/files/:fileId`
- `DELETE /users/:userId/google/drive/files/:fileId`

### Docs, Sheets and Slides
- `GET /users/:userId/google/docs/:documentId`
- `POST /users/:userId/google/docs/:documentId/batchUpdate`
- `GET /users/:userId/google/sheets/:spreadsheetId`
- `PUT /users/:userId/google/sheets/:spreadsheetId/values`
- `GET /users/:userId/google/slides/:presentationId`
- `POST /users/:userId/google/slides/:presentationId/batchUpdate`

### Gmail
- `GET /users/:userId/google/gmail/messages`
- `GET /users/:userId/google/gmail/messages/:messageId`
- `POST /users/:userId/google/gmail/messages/send`
- `POST /users/:userId/google/gmail/messages/:messageId/modify`

### Tasks and Contacts
- `GET /users/:userId/google/tasks/lists`
- `GET /users/:userId/google/tasks`
- `POST /users/:userId/google/tasks`
- `PATCH /users/:userId/google/tasks/:taskId`
- `DELETE /users/:userId/google/tasks/:taskId`
- `GET /users/:userId/google/contacts`

### YouTube
- `GET /users/:userId/google/youtube/channels`
- `GET /users/:userId/google/youtube/subscriptions`
- `GET /users/:userId/google/youtube/search`
- `GET /users/:userId/google/youtube/videos`

These endpoints execute calls with the user's encrypted Google credentials inside MAX Auth. They do not expose provider tokens to MAX AI Backend.

## Required production configuration

MAX Auth production must have:
- `MAX_AUTH_SERVICE_TOKEN`
- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI`
- `GOOGLE_TOKEN_ENCRYPTION_KEY`

Google Cloud must have the required APIs enabled for the scopes/features being used. The OAuth redirect URI must exactly match:

`https://auth.max-ai.name.ng/api/v1/connected-accounts/google/calendar/callback`

The Google verification/demo-video step can remain pending until the product is ready for submission.

## Explicit consent for derived interest profiles

MAX Auth exposes an authenticated account-owner control:

- `PATCH /api/v1/profile/ai/interest-profile-consent`
- Request body: `{ "enabled": true }` to grant consent or `{ "enabled": false }` to revoke it.

The consent state is returned in the internal personalization snapshot at:

`profile.preferences.personalization.interestProfile.enabled`

Only the exact boolean value `true` authorizes MAX Backend to persist derived cross-service interest signals. Missing, malformed or false values mean no consent. Linking a provider account authorizes the provider scopes shown during OAuth, but is not by itself consent to build a persistent cross-service interest profile.

On revocation, MAX Auth clears the cached derived `connectedServices` signals in the same transaction as the consent change and records an audit event. MAX Backend must stop future signal writes and omit cached derived service signals from model context. User-authored interests and preferences remain separate and are not erased by this control.
