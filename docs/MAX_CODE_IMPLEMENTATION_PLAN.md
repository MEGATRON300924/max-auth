# Max Code Product & Integration Plan

Status: approved product requirements; implementation specification
Owner: MAX Auth
Scope: MAX Auth API, persistence, billing, entitlements and downstream access checks

## 1. Product identity

Max Code is an independent coding product entitlement. It must never replace a user's primary MAX subscription tier (FREE, STUDENT, PLUS, PRO, ULTRA, ONE, BUSINESS or ENTERPRISE).

Purchase sources:
- STANDALONE: Max Code subscription purchased independently.
- ADDON: Max Code add-on attached to an eligible STUDENT, PLUS, PRO or ULTRA subscription.
- MAX_ONE_INCLUDED: derived entitlement while the user's effective primary tier is ONE; no separate charge.

## 2. Approved pricing

Monthly prices:
| Purchase | International list price | Nigeria list price |
|---|---:|---:|
| Standalone Max Code | USD 5.99 | NGN 5,000 |
| Add-on for Student / Plus / Pro / Ultra | USD 1.00 | NGN 550 |
| Max One | Included | Included |

Prices are country-aware product prices, not automatic FX conversions. MAX Auth's selected-country and regional-pricing eligibility policy remains authoritative. Do not change existing base-plan prices.

Provider routing:
- Nigeria: Paystack, NGN.
- Other supported countries: AgentOS, USD.
- Never fabricate provider plan IDs. Checkout must fail safely with a clear not-configured response until the relevant provider product/plan is configured.

## 3. Different usage allowances

Standalone and add-on purchases must have different Max Code usage allowances. The exact numeric quotas are intentionally NOT set in this specification and must be configured separately after product capacity and billing economics are approved.

Represent allowance as server-side entitlement configuration, not UI-only logic. Suggested configuration keys:
- MAX_CODE_STANDALONE_MONTHLY_ALLOWANCE
- MAX_CODE_ADDON_MONTHLY_ALLOWANCE

The entitlement response should include the effective allowance and usage period. Max One allowance should be independently configurable and must not be inferred to equal either other allowance until approved.

Coding capability quality and feature scope remain the same across purchase sources; only usage allowance differs.

## 4. Capability scope

Included:
- Code explanation, generation, review and refactoring.
- Debugging and error analysis.
- Functions, components, scripts, API handlers, SQL/schema snippets and tests.
- Small project features and targeted changes across related files.
- Repository/codebase understanding and limited, targeted GitHub assistance.

Excluded:
- Full project ZIP generation.
- Large autonomous repository-wide changes or large PR workflows.
- Long-running, multi-hour autonomous coding tasks.
- APK, Android, iOS, desktop app compilation/build execution.
- Large-scale CI/CD, autonomous deployments or app packaging.

Enforce restrictions in backend authorization/execution policy, not only system prompts or frontend UI.

## 5. Data model direction

Add a dedicated Max Code subscription/product model rather than adding MAX_CODE to SubscriptionTier. It should capture:
- userId, purchaseSource, status, billingInterval
- provider, provider customer/subscription identifiers
- provider product/plan identifier where configured
- currency, amountMinor and provider reference
- current period start/end, cancellation-at-period-end
- timestamps and environment (test/live)

Use unique constraints for provider subscription/reference identifiers and indexes for user/status/period. Preserve auditability and webhook idempotency.

A separate payment record or generalized billing-item model must identify the product as MAX_CODE; do not force it into BillingPayment.tier if that would misrepresent the user's base plan.

## 6. Entitlement contract

Expose a canonical effective entitlement, for example:
{
  "maxCode": {
    "enabled": true,
    "source": "STANDALONE | ADDON | MAX_ONE_INCLUDED",
    "status": "ACTIVE | PENDING | PAST_DUE | CANCELED | EXPIRED",
    "allowance": { "limit": 0, "used": 0, "periodEndsAt": null }
  }
}

This is a contract example, not a literal configured quota. Omit or null unavailable fields. All access decisions must be calculated server-side from verified subscription state.

Precedence:
1. Active Max One primary entitlement grants included access.
2. Otherwise, an active standalone Max Code subscription grants access.
3. Otherwise, an active add-on grants access only while the base subscription remains eligible and active.
4. No valid source means disabled.

Do not double-charge or double-count allowances if a user has overlapping sources. Define deterministic precedence and preserve the highest applicable allowance only if that policy is explicitly approved; otherwise return a single source according to the precedence above.

## 7. API work

Extend subscription/product APIs to return:
- Max Code product catalog and localized prices.
- Current effective Max Code entitlement.
- Purchase source, status, billing provider and period dates.
- Effective usage allowance and usage counters.

Add authenticated operations for:
- Starting standalone checkout.
- Starting add-on checkout.
- Canceling/reactivating the Max Code add-on or standalone subscription.
- Refreshing entitlement state.

Use idempotency keys and validate country, base tier eligibility, provider availability and existing active/pending purchases.

## 8. Billing and webhook lifecycle

Implement provider-specific checkout only after actual provider product/plan IDs and supported recurring-item semantics are confirmed.

Handle verified events for:
- Checkout/payment success and pending/failure.
- Subscription activation and renewal.
- Past-due/payment failure.
- Cancellation at period end and immediate cancellation where supported.
- Refund/chargeback/revocation where provider events support it.

Webhook handlers must be idempotent, environment-aware and must never activate access from an unverified client redirect.

For add-ons, do not assume Paystack or AgentOS supports attaching an independent recurring item to an existing subscription. If native add-on billing is unavailable, create a separately billed recurring Max Code subscription and clearly represent it as an add-on in MAX Auth. Do not alter the user's existing base-plan charge.

## 9. Security and downstream integration

- Entitlement endpoint must require authenticated user context.
- Downstream services must validate trusted MAX Auth tokens/server-to-server responses.
- Never trust client-submitted tier, entitlement, source or allowance.
- Include a stable entitlement version/updatedAt field for cache invalidation.
- Keep Max Code execution limits distinct from general MAX plan message limits.
- Return structured capability-denial reasons so MAX Chat can show an upgrade card.

## 10. Acceptance criteria

- Max Code purchase never changes the primary subscription tier.
- Max One gets included access without a Max Code charge.
- Student/Plus/Pro/Ultra can purchase and cancel the NGN 550 / USD 1 add-on.
- Standalone is NGN 5,000 / USD 5.99 monthly.
- Standalone and add-on have distinct configurable usage allowances.
- Existing plan checkout, renewal, cancellation and webhook behavior remains unchanged.
- Invalid/unconfigured provider products fail safely.
- Duplicate webhooks cannot duplicate payments, subscriptions or allowance grants.
- Expired, canceled or unpaid subscriptions cannot retain access beyond the paid period.
- Tests cover all purchase sources, provider lifecycle and eligibility transitions.

## 11. Approved monthly usage allowances

- Standalone Max Code: 500 requests per month.
- Max Code add-on: 100 requests per month.
- Max One included entitlement: 1,000 requests per month.
- Usage is counted separately from ordinary MAX Chat messages.
- Usage periods follow an active Max Code subscription billing period; Max One included access uses a UTC calendar month.
- Unused requests do not roll over. A trusted MAX service can release a consumed request only when the request failed due to a MAX system error.
- Limits are configured through `MAX_CODE_STANDALONE_MONTHLY_ALLOWANCE` (500), `MAX_CODE_ADDON_MONTHLY_ALLOWANCE` (100), and `MAX_CODE_MAX_ONE_MONTHLY_ALLOWANCE` (1000). The period keeps one cumulative used-request counter; if entitlement source or allowance changes mid-period, the new allowance applies without resetting usage.
- MAX Backend integration contract: call `POST /api/v1/subscriptions/internal/users/:userId/max-code/usage/consume` with `x-max-auth-service-token`, `x-max-user-id`, and `{ "idempotencyKey": "<stable request key>" }` before starting a coding request. On a MAX system failure only, call `POST /api/v1/subscriptions/internal/users/:userId/max-code/usage/release` with the same headers/body. A repeated consume with the same key is idempotent; a released key cannot be charged twice.

## 12. Open configuration gates

- Numeric monthly allowance for standalone.
- Numeric monthly allowance for add-on.
- Max One included allowance.
- Confirm actual Paystack recurring product/plan setup for NGN 5,000 and NGN 550.
- Confirm AgentOS product/plan setup for USD 5.99 and USD 1.
- Confirm whether each provider supports independent recurring add-on subscriptions; implement separate recurring subscriptions if not.
