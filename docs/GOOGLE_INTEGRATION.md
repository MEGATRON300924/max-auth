# MAX Google Integration

MAX Auth uses one Google OAuth connection for core Google Workspace integrations.

## Current implementation status

The current source in `src/services/connectedAccounts.service.ts` requests the broad Drive scope:

- `https://www.googleapis.com/auth/drive`

This is a restricted scope. The earlier statement that the implementation requests `drive.file` was inaccurate and has been removed. The source also requests Calendar, Gmail, Tasks, Contacts, and YouTube scopes.

**Important:** this describes the current source request, not the exact grants held by every production token. The actual token response scope is stored on the connected account and must be audited before changing consent behavior.

## Current OAuth scopes requested by source

- openid
- email
- profile
- https://www.googleapis.com/auth/calendar.events
- https://www.googleapis.com/auth/calendar.calendarlist.readonly
- https://www.googleapis.com/auth/drive
- https://www.googleapis.com/auth/gmail.modify
- https://www.googleapis.com/auth/tasks
- https://www.googleapis.com/auth/contacts.readonly
- https://www.googleapis.com/auth/youtube.readonly

## Google APIs to enable

- Calendar API
- Drive API
- Docs API
- Sheets API
- Slides API
- Gmail API
- Tasks API
- People API
- YouTube Data API

## OAuth redirect URI

https://auth.max-ai.name.ng/api/v1/connected-accounts/google/calendar/callback

## Google Docs authorization and operations

The Google OAuth request includes `https://www.googleapis.com/auth/documents` in addition to the existing full Drive scope. MAX Auth uses the dedicated Docs scope for Docs create, read and batch-update calls. The Drive scope remains necessary for Drive-wide file discovery and file management.

- Create a Google Doc by title.
- Read a Google Doc by document ID.
- Apply validated Google Docs batchUpdate requests.
- Docs API access is still bounded by the connected Google account's actual granted scopes and Google-side permissions.

## Implemented service areas

- Google Calendar: calendars and event CRUD
- Google Drive: file listing, metadata create/update/delete
- Google Docs: read and batchUpdate
- Google Sheets: read and values update
- Google Slides: read and batchUpdate
- Gmail: message listing, message read, send, label modification
- Google Tasks: lists and task CRUD
- Google Contacts: read connections
- YouTube: channel, subscription, search and video lookup

## Token handling

Tokens and PKCE verifier/state values are encrypted or hashed by MAX Auth. Refresh tokens are retained for offline API access. Google scope checks use the actual scope string stored on the connected account.

## Planned progressive Drive permissions

The intended future default is selected-file access using `drive.file` and Google Picker, with broader Drive access available only as a separate, explicit user upgrade. This is **not implemented yet**.

Before reducing the requested scopes, audit deployed grants and test the impact on existing Drive, Docs, Sheets and Slides features. Google restricted-scope verification and any required security assessment must be completed before enabling restricted scopes broadly.
