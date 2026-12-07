# MAX Auth organisation and MAX AI Schools integration contract

This document describes the MAX Auth backend contract for organisation identity and membership. MAX Auth is the source of truth for account identity, organisation identity, general organisation membership, and organisation assets. MAX Backend remains authoritative for school-specific membership roles and school data.

## Organisation classification

The existing `Business` record is the canonical organisation identity. No parallel school organisation table is introduced in MAX Auth.

- `businessType: "EDUCATION"` identifies an education organisation.
- Other existing business type values remain unchanged.
- `organisationType` in the context response is normalised to `EDUCATION` for education organisations and `BUSINESS` otherwise.
- `status` and `verificationStatus` remain independent. An active membership does not imply that an organisation is verified.
- `logoUrl` is the public organisation logo URL. Logo bytes are never returned in JSON.

## Authenticated organisation context

`GET /api/v1/businesses/context`

Requires a normal authenticated MAX Auth access token. Responses set `Cache-Control: no-store`.

Optional query parameter:

- `activeOrganisationId`: the internal UUID (`Business.id`) of the organisation the client currently has selected. MAX Auth resolves it against the authenticated user's current memberships on every request. It is not accepted as proof of membership and is not persisted as an account-wide mutable preference.

Response shape:

```json
{
  "success": true,
  "data": {
    "userId": "MAX_AUTH_USER_UUID",
    "activeOrganisationId": "BUSINESS_UUID_OR_NULL",
    "organisations": [
      {
        "id": "BUSINESS_UUID",
        "businessId": "maxbiz_public_reference",
        "name": "Example School",
        "legalName": "Example School Limited",
        "organisationType": "EDUCATION",
        "businessType": "EDUCATION",
        "status": "ACTIVE",
        "verificationStatus": "VERIFIED",
        "logoUrl": "https://auth.max-ai.name.ng/api/v1/businesses/BUSINESS_UUID/logo",
        "membership": {
          "id": "BUSINESS_MEMBERSHIP_UUID",
          "role": "MEMBER",
          "status": "ACTIVE",
          "isActive": true,
          "joinedAt": "2026-12-07T00:00:00.000Z"
        }
      }
    ]
  }
}
```

The example values are illustrative. `activeOrganisationId` is null when no organisation is selected. If a supplied organisation ID is not an active membership, the endpoint returns `403 ORGANISATION_CONTEXT_NOT_AVAILABLE`. Membership and organisation state are read from the database on each request; clients must not cache this response as an authorization decision.

## General roles versus school roles

MAX Auth's existing `BusinessMemberRole` enum remains the general organisation role system: `OWNER`, `ADMINISTRATOR`, `MANAGER`, `MEMBER`, `VIEWER`, and `DEVELOPER`.

MAX Auth does not add `TEACHER`, `STUDENT`, `STAFF`, or `PARENT` to this enum. Those are school-specific roles owned by MAX Backend's `SchoolMembership.role` (`SchoolMemberRole`). A frontend-provided role is never an authorization source.

MAX Backend must resolve school roles from its own active `SchoolMembership` record using the authenticated MAX Auth subject and the requested school ID. The school role must be revalidated for protected operations. MAX Auth organisation context deliberately does not claim to contain a school-specific role.

## Organisation logos

The existing `Business.logoUrl` field is used. Logo uploads are owner/administrator-only and accept PNG, JPEG, or WebP image data up to 512 KiB. The service validates the content signature and stores image bytes and MIME type in a separate one-to-one `BusinessLogo` table. Keeping binary data out of the `Business` row prevents existing organisation queries from accidentally serializing logo bytes. The public logo route returns the image with `X-Content-Type-Options: nosniff`; it does not expose raw bytes through business JSON responses.

- `POST /api/v1/businesses/:businessId/logo` body: `{ "contentType": "image/png", "data": "BASE64_IMAGE_DATA" }`
- `DELETE /api/v1/businesses/:businessId/logo`
- `GET /api/v1/businesses/:businessId/logo` public image response (404 when no active organisation logo exists)

The frontend should display the uploaded organisation logo on the organisation badge. When `logoUrl` is null, it should use the MAX AI Schools default icon. The badge role label must come from MAX Backend's school membership response, not from MAX Auth's general role.

## Existing endpoints and compatibility

Existing `GET /api/v1/businesses`, `GET /api/v1/businesses/:businessId`, invitation, member, audit, and OAuth routes remain in place. Existing commercial organisations and their role semantics are unchanged. Existing OAuth userinfo claims are not expanded with mutable organisation or school membership data.

Business invitations remain general organisation invitations. School staff invitations and student join links remain MAX Backend school workflows and must not be treated as the same invitation type.

## Verification boundary

A school workspace must not become usable solely because its linked organisation has `businessType = EDUCATION`. MAX Backend must verify that the linked MAX Auth organisation is active and `verificationStatus = VERIFIED` before allowing school workspace activation or protected school operations. The school itself has its separate MAX Schools verification status.
