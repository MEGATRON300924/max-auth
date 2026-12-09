# MAX AI Ecosystem waitlist integration

The waitlist is a separate newsletter audience. It does not create a MAX Auth identity, password, session, OAuth grant, or subscription plan.

## Public registration contract

- Production API base: `https://auth.max-ai.name.ng/api/v1`
- Method: `POST`
- Endpoint: `/newsletter/subscribers`
- Full URL: `https://auth.max-ai.name.ng/api/v1/newsletter/subscribers`
- Authentication: none
- Content-Type: `application/json`
- Allowed browser origin: exactly `https://max-ai.name.ng`
- CORS preflight: `OPTIONS`, allowed request header `Content-Type`
- Rate limit: 5 submissions per client IP per 15 minutes.

Request body:

```json
{
  "email": "person@example.com",
  "userType": "Newsletter",
  "source": "MAX AI Ecosystem Waitlist"
}
```

The server trims and lowercases the email, validates its format and length, and enforces the user type and source. A hidden optional `website` honeypot field is supported; a non-empty value is silently accepted but not stored.

### New subscription (HTTP 201)

```json
{
  "success": true,
  "data": {
    "subscribed": true,
    "duplicate": false,
    "userType": "Newsletter",
    "source": "MAX AI Ecosystem Waitlist",
    "status": "active",
    "subscribedAt": "2026-12-09T18:00:00.000Z",
    "message": "You’re on the MAX AI Ecosystem waitlist."
  }
}
```

### Already active (HTTP 200)

```json
{
  "success": true,
  "data": {
    "subscribed": true,
    "duplicate": true,
    "status": "already_subscribed",
    "message": "This email is already on the MAX AI Ecosystem waitlist."
  }
}
```

Submitting an address that previously unsubscribed is treated as a new explicit opt-in: the record becomes active again and its subscription date is refreshed.

### Errors

- `400 VALIDATION_ERROR` (or the validator's equivalent code): invalid/missing email, user type, or source.
- `403 ORIGIN_NOT_ALLOWED`: a browser request has an Origin other than `https://max-ai.name.ng`.
- `429 NEWSLETTER_RATE_LIMITED`: more than 5 submissions in 15 minutes from the same IP.
- `500 INTERNAL_ERROR`: unexpected server/database failure.

All JSON errors use the standard MAX Auth envelope:

```json
{ "success": false, "error": { "code": "ERROR_CODE", "message": "Human-readable message" } }
```

## Unsubscribe

Each newsletter broadcast recipient gets a unique, cryptographically random unsubscribe token. Only its SHA-256 hash is stored. The email link is:

`GET https://auth.max-ai.name.ng/api/v1/newsletter/unsubscribe?token=<token>`

The GET link displays a confirmation page; the user must submit its POST form to mark the record `UNSUBSCRIBED`. This avoids email security scanners unsubscribing recipients merely by opening links. Future Newsletter broadcasts query only `status = ACTIVE`; unsubscribed addresses are excluded. No authenticated account is required.

## Broadcast and dashboard

The existing authenticated Broadcast Centre accepts `audience: "NEWSLETTER"`. This audience targets only active newsletter records, sends email only (no in-app account notification), stores a separate recipient row per broadcast/subscriber, and records email delivery results. Unique constraints prevent duplicate recipient rows for the same broadcast. The admin Broadcast Centre sends an idempotency key with each submission; retrying the same request returns the existing broadcast and does not send it again. Existing `ALL` and `SELECTED` authenticated-user audiences remain separate.

The admin-only subscriber list is `GET /api/v1/admin/newsletter/subscribers?page=1&limit=25&search=&status=ACTIVE`; status may be `ACTIVE` or `UNSUBSCRIBED`. It returns total, active, and unsubscribed counts plus paginated email, user type, source, status, and subscription date.

## Environment and deployment

No new environment variables are introduced. The existing MAX Auth deployment must retain:

- `DATABASE_URL`
- `CSRF_SECRET` (at least 32 bytes; used by the existing application security configuration)
- `APP_URL=https://auth.max-ai.name.ng`
- `MAIL_PROVIDER=resend`
- `RESEND_API_KEY`
- `MAIL_FROM`

The public registration request itself does not need an API key or any administrative credential. Confirmation emails on initial signup are intentionally not sent; the existing Resend infrastructure is used for Broadcast email delivery.

**Release gate:** this contract becomes available in production only after the backend PR is merged, the newsletter database migration is applied, and the MAX Auth Render service has deployed the merged commit. Do not point the public waitlist form at this endpoint before those steps are complete.
