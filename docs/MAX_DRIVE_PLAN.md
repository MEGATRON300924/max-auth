# MAX Drive — Progressive Permissions Plan

Status: architecture and migration plan; implementation not yet started.

## Ownership

MAX Auth remains the single owner of Google identity, OAuth consent, token storage, token refresh, scope grants, connection health, disconnect/revoke, and audit events. Do not create a second Google OAuth connection or duplicate token store.

## Existing implementation findings

- Google Workspace OAuth is implemented in `src/services/connectedAccounts.service.ts`.
- OAuth state and PKCE verifier are persisted; the verifier and Google access/refresh tokens are encrypted.
- Refresh is serialized with `singleFlight`, and invalid refresh grants mark the account `REAUTH_REQUIRED`.
- The current `GOOGLE_SCOPES` constant requests `https://www.googleapis.com/auth/drive`.
- Drive, Docs, Sheets, and Slides service methods currently require that broad Drive scope.
- `docs/GOOGLE_INTEGRATION.md` incorrectly documents `drive.file` as the current requested scope. Correct this documentation as part of the implementation.
- `ConnectedAccount` currently stores a single scope string and has no explicit Drive permission-tier field.

## Permission model

1. **Selected files (default)** — request `https://www.googleapis.com/auth/drive.file`; user selects or creates files through Google Picker. MAX may access only files created by MAX or explicitly selected/opened by the user for MAX.
2. **Full Drive access (optional upgrade)** — separately request a restricted Drive scope only after a clear user action and a dedicated explanation. Support read-only access using `drive.readonly` and read/write management using `drive` only where the product feature requires it. Do not silently request the broad scope during ordinary Google connection.
3. **Downgrade/disconnect** — provide a clear route to remove the broader grant and reconnect at the lower tier; disconnect must revoke the Google grant where possible and delete local credentials.

## Migration constraints

- Do not replace the current scope list blindly: Calendar, Gmail, Tasks, Contacts, YouTube and Workspace features share this OAuth connection.
- Audit deployed consent grants and actual stored token scopes before rollout. Source code cannot establish what scopes existing production tokens currently hold.
- Preserve non-Drive Google scopes and all existing Workspace functionality.
- Treat the token response's actual `scope` as authoritative; never infer a grant from the requested scope list.
- A single connected-account row may retain the union of granted scopes after incremental authorization. Store/derive an explicit Drive access tier from verified granted scopes, not from UI selection or requested scopes.
- Google Picker must be initialized with the supported token and app configuration, and selected file IDs must be validated server-side against the authenticated user's Google grant.
- Do not expose access or refresh tokens to MAX Chat, the browser, or model context.

## MAX Auth implementation work

- Reconcile the documentation and actual scope configuration.
- Add a dedicated incremental authorization path for Drive permission upgrades using state, PKCE, account ownership checks and the existing encrypted token lifecycle.
- Persist verified scope grants and a derived Drive access tier (selected-file, read-only, full read/write); choose a migration-safe schema representation after inspecting production DB and generated Prisma client.
- Merge newly granted scopes with existing grants when Google returns a partial scope set; preserve an existing refresh token if Google omits a new one.
- Add endpoints to report Drive connection/access tier, begin upgrade, and downgrade/revoke broad Drive permission.
- Add server-side Drive operations for file metadata, content download/export and upload/create, enforcing scope tier on every operation.
- Add audit events for permission upgrade, downgrade and revoke; avoid logging tokens or file contents.
- Ensure disconnect/revoke invalidates local credentials and connection state.

## Acceptance criteria

- Existing Google Calendar/Gmail/Tasks/Contacts/YouTube flows continue working.
- Default connection does not request broad Drive access.
- Selected-file operations cannot enumerate or mutate unrelated Drive files.
- Full access is never granted without an explicit, recorded user action.
- API authorization checks use verified granted scopes, not client-provided tier values.
- Token refresh, reconnect, downgrade and revoke are covered by automated tests.
- Production migration and Google OAuth verification/security assessment are completed before enabling restricted-scope functionality broadly.

## Rollout sequence

1. Inventory deployed scopes, OAuth consent configuration, token records and existing Google Workspace dependencies.
2. Implement and test MAX Auth scope/tier migration and incremental consent.
3. Expose a stable Drive capability contract for MAX Backend.
4. Deploy behind a feature flag and test with a dedicated Google test account.
5. Enable selected-file access; offer full-access upgrade only after compliance review.
