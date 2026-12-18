# MAX Auth Integration Entitlements

## Current implementation

MAX Auth exposes an authenticated integration catalogue and effective entitlement read API. The catalogue is code-defined and deliberately does not create new OAuth providers, credentials, or database tables.

### Endpoints

- `GET /api/v1/integrations/catalog` — full catalogue with access level, feature permissions, connector status and entitlement source.
- `GET /api/v1/integrations/entitlements` — compact effective entitlement map.
- `GET /api/v1/integrations/:integrationId/entitlement` — one integration's effective entitlement.

All endpoints require a valid MAX Auth session or the approved MAX Chat OAuth access token with `account:read`. Responses are marked `Cache-Control: no-store`.

## Resolution rules

- The current effective personal plan is resolved using the existing `resolveSubscriptionEntitlement` service.
- MAX One includes MAX Code, consistent with the existing MAX Code billing service.
- An active LIVE standalone or add-on MAX Code subscription grants the MAX Code integration package.
- MAX Code add-on access does not upgrade the user's personal plan.
- MAX Home is FULL on every personal plan.
- School-managed integrations are not granted by a personal plan. They report `requiresOrganisationEntitlement: true` until organisation membership and school policy are resolved by the MAX AI Schools integration.
- `COMING_SOON` entries are visible in the catalogue but never report as actionable entitlements.
- BASIC permits READ features only; FULL permits all listed feature permission levels.

## Connector status is not entitlement

The catalogue distinguishes plan eligibility from implementation status. Do not expose a connector as usable merely because a plan includes it. Before enabling a provider action, the calling service must also verify the provider connection, OAuth scopes, user/organisation policy and the actual connector implementation.

## Deliberate scope boundary

This first layer does not change existing connected-account OAuth callbacks, scopes, token storage, provider routes or production database schema. It provides the central entitlement read contract first. Provider-route enforcement and organisation-level school entitlements must be introduced in follow-up work with regression tests so existing Google, Spotify, Discord, Microsoft, GitHub and MAX Code workflows are not accidentally broken.
