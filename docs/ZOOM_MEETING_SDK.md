# Zoom Meeting SDK for MAX Chat

This document covers the human meeting experience embedded at `https://chat.max-ai.name.ng/zoom`.

## Zoom Marketplace setup

1. Open the existing MAX AI General app in the Zoom App Marketplace.
2. Under **Features → Embed**, enable **Meeting SDK**.
3. In the app credentials, use the current Client ID and Client Secret. If this is the same app used for Zoom OAuth, MAX Auth can reuse `ZOOM_CLIENT_ID` and `ZOOM_CLIENT_SECRET`.
4. Under the SDK domain allow list, add `chat.max-ai.name.ng`. Add a separate exact development or preview domain only when you intend to test from it.
5. Under **Scopes**, enable **User → View a user's zak token** (OAuth scope `user:read:token`).
6. Save the Zoom app changes.

The Meeting SDK uses the Client ID and Client Secret shown in the Zoom app's **SDK Credentials** section. Do not assume these are identical to the OAuth API credentials already stored in `ZOOM_CLIENT_ID` / `ZOOM_CLIENT_SECRET`. Set these additional MAX Auth environment variables from the SDK Credentials section:

```env
ZOOM_MEETING_SDK_CLIENT_ID=
ZOOM_MEETING_SDK_CLIENT_SECRET=
```

Keep the SDK Client Secret exclusively in MAX Auth; never put it in MAX Chat, browser code, desktop assets, or a repository.

## Existing Zoom connections

MAX Auth now requests the `user:read:token` scope when a user connects or reconnects Zoom. Existing connected users must reconnect after the Zoom Marketplace scope is enabled so Zoom issues an access token with that permission.

## Authorization model

- MAX Auth generates the Meeting SDK HS256 JWT on the server using the app Client Secret.
- Participant joins use role `0` and a ZAK token for the connected Zoom user.
- Host starts use role `1`, a ZAK token, and a server-side ownership check against the meeting's Zoom `host_id`.
- Host starts additionally require the MAX Zoom `EXECUTE` entitlement.
- Meeting signatures and ZAKs are short-lived and returned with no-store headers. They must not be persisted or logged by MAX Chat.
- Meeting passcodes remain in the browser and are passed directly to the Zoom SDK.

## External meetings and distribution

Zoom requires Meeting SDK apps to be reviewed/approved for meetings hosted outside the developer's Zoom account. A Local Test app is limited to the developer account's permitted testers. The connected user must authorize the app and the app must use an appropriate ZAK or OBF authorization flow.

The Meeting SDK is for human participants. Do not use it as a bot or AI notetaker. Use Zoom RTMS for authorized AI meeting media and transcription workflows.

## Smoke test

1. Deploy MAX Auth and MAX Chat with the corresponding Meeting SDK PRs.
2. Confirm Meeting SDK is enabled and `chat.max-ai.name.ng` is on the SDK domain allow list.
3. Confirm the Zoom app has `user:read:token` enabled.
4. Reconnect Zoom from MAX Auth / Connected Apps.
5. Open MAX Chat → Tools → Connected Apps → Zoom → **Open meeting room**.
6. Join a meeting as participant.
7. For a meeting owned by the connected Zoom account, select **Start as host**. MAX Auth verifies ownership and requires the EXECUTE entitlement before issuing a host signature and ZAK.
8. Test a meeting hosted outside the developer account only after Zoom app review/approved distribution.
