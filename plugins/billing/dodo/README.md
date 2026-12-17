# `@betterrewards/dodo`

Dodo Payments helpers for a self-hosted [betterrewards](../../../README.md) instance: Standard
Webhooks signature verification, structural webhook payload types, event classification, key
helpers and referral checkout fields.

Setup guide: <https://betterrewards.network/docs/connect-dodo>.

## Attribution

Dodo Payments carries our click id in `metadata.betterrewards_referral` (`betterrewards_referral`
in `metadata`; the same key as Stripe). On the SaaS server:

```ts
import { readClickId, referralMetadata, withReferral, withReferralLink } from "@betterrewards/dodo";

// The snippet's first-party cookie on the SaaS site.
const clickId = readClickId(request.headers.get("cookie"));

// Checkout session params (one-time or subscription): metadata.betterrewards_referral.
const session = await dodo.checkoutSessions.create(
  withReferral({ product_cart: [{ product_id: "pdt_123", quantity: 1 }], return_url }, clickId),
);

// Static payment links: append ?metadata_betterrewards_referral=<clickId> (any query parameter
// starting with metadata_ becomes checkout metadata).
const url = withReferralLink("https://test.checkout.dodopayments.com/buy/pdt_123", clickId);

// Or pass the metadata object directly:
referralMetadata(clickId); // { betterrewards_referral: "clk_…" } (empty for a foreign value)
```

Dodo returns metadata on payment, subscription, refund and customer webhooks. Checkout session
metadata lands on the resulting payment; renewal payments carry the subscription's metadata (see
[Subscription Payments](https://docs.dodopayments.com/integrations/datafast#subscription-payments)),
so setting the subscription metadata (or checkout metadata that Dodo copies to the subscription)
keeps renewals attributed without the cookie. If the customer metadata has the click id (for
example set at signup), it is read as a fallback; a `subscription.*` webhook or one subscription
API read is the last fallback when a subscription payment has no click.

Primary docs:
- Metadata guide: <https://docs.dodopayments.com/api-reference/metadata>
- Checkout sessions: <https://docs.dodopayments.com/developer-resources/checkout-session>
- Payment links and `metadata_*`: <https://docs.dodopayments.com/api-reference/metadata>
- FAQ Q132 (subscription payments omit `product_id`):
  <https://docs.dodopayments.com/miscellaneous/faq>

## Webhooks

Dodo Payments signs webhooks with [Standard Webhooks](https://www.standardwebhooks.com/):
`webhook-id`, `webhook-timestamp`, `webhook-signature` (`v1,<base64>`, space-separated for
rotation), HMAC-SHA256 over `${webhook-id}.${webhook-timestamp}.${body}`, secret `whsec_<base64>`
(or raw base64), 5-minute timestamp tolerance.

```ts
import { verifyDodoWebhook } from "@betterrewards/dodo";

const webhookId = await verifyDodoWebhook({
  headers: request.headers,
  body: rawBody,
  secret: process.env.DODO_WEBHOOK_SECRET,
  now: new Date(),
});
// webhookId is also the idempotency key (webhook-id).
```

Handled events (`DODO_REQUIRED_EVENTS`):
- `payment.succeeded` — one-time payments and every subscription charge (first, renewal, trial
  `$0`, plan-change proration). `charge_type` distinguishes `new`, `renewal`, `plan_change`.
- `payment.failed` — recorded/ignored.
- `refund.succeeded` — full or partial refund (incremental amount; tax-excluded commission base).
- `refund.failed` — restores that refund's reversal.
- `dispute.opened` — reversible reversal (`reason: "dispute"`); `dispute.won` restores only the
  dispute's share; `dispute.lost` leaves it reversed.
- `subscription.active` / `subscription.renewed` / `subscription.updated` /
  `subscription.plan_changed` — remembered subscription context (product, metadata, start).
- `subscription.cancelled` / `subscription.expired` — ends the referral.
- Other events are recorded as ignored.

Docs:
- Webhooks and verification: <https://docs.dodopayments.com/developer-resources/webhooks>
- Event catalog: <https://docs.dodopayments.com/developer-resources/webhooks/intents/webhook-events-guide>
- Payment payloads: <https://docs.dodopayments.com/developer-resources/webhooks/intents/payment>
- Subscription payloads: <https://docs.dodopayments.com/developer-resources/webhooks/intents/subscription>
- Refund payloads: <https://docs.dodopayments.com/developer-resources/webhooks/intents/refund>
- Dispute payloads: <https://docs.dodopayments.com/developer-resources/webhooks/intents/dispute>
- Testing webhooks (`dodo wh listen`, `dodo wh trigger`): <https://docs.dodopayments.com/developer-resources/sdks/cli>

## Setup and API operations

API base URLs: `https://test.dodopayments.com` (keys starting `dodo_test_`) and
`https://live.dodopayments.com` (keys starting `dodo_live_`). The client sends
`Authorization: Bearer <key>` and detects the mode with `GET /me` (a test key is refused by the
live server). Endpoints used by the integration:

- Credentials/mode: <https://docs.dodopayments.com/api-reference/me/get-me>
- Products and prices: <https://docs.dodopayments.com/api-reference/products/get-products>
- Discounts: <https://docs.dodopayments.com/api-reference/discounts/create-discount>,
  <https://docs.dodopayments.com/api-reference/discounts/update-discount>,
  <https://docs.dodopayments.com/api-reference/discounts/list-discounts>,
  <https://docs.dodopayments.com/api-reference/discounts/get-discount-by-code>,
  <https://docs.dodopayments.com/api-reference/discounts/delete-discount>
  (percentage `amount` is in basis points; `subscription_cycles` limits recurring cycles)
- Webhook endpoints: <https://docs.dodopayments.com/api-reference/webhooks/create-webhook>,
  <https://docs.dodopayments.com/api-reference/webhooks/list-webhooks>,
  <https://docs.dodopayments.com/api-reference/webhooks/update-webhook>,
  <https://docs.dodopayments.com/api-reference/webhooks/delete-webhook>,
  <https://docs.dodopayments.com/api-reference/webhooks/get-webhook-signing-key>
- Subscriptions: <https://docs.dodopayments.com/api-reference/subscriptions/get-subscriptions>
- Refunds: <https://docs.dodopayments.com/api-reference/refunds/post-refunds>
- Disputes: <https://docs.dodopayments.com/api-reference/disputes/get-disputes-1>

Promotion codes use the program coupon template (`brc1_…`, 1 discount object per code). The
provider discount is a percentage code restricted to the program's products with
`subscription_cycles: 1` for a one-time discount, `N` for a repeating N-month discount, and no
cycle limit for a lifetime discount. Disabling moves `expires_at` to the past (preserving the
original in metadata) because Dodo has no active flag and `DELETE /discounts/{id}` is a soft
delete; enabling clears/restores it.

## Notes and unverified details

- **Repeating duration maps months to billing cycles.** Dodo's discount field is
  `subscription_cycles` (cycles, not calendar months). For monthly subscriptions they match; for
  annual subscriptions N cycles is N years. Verified field semantics against the discount docs.
- **Subscription payment product id.** `payment.succeeded` for a subscription does not include a
  top-level product id (FAQ Q132); the integration uses the product from a remembered
  `subscription.*` webhook or the payment's own cart when present, else treats the line as
  product-agnostic. A subscription API read is used only when attribution metadata is missing and
  there is no existing referral.
- **Dispute amount.** Dodo returns the dispute amount as a decimal string; the integration
  reverses the disputed payment (or the remaining un-reversed share) and restores only the
  dispute's own reversal on `dispute.won`, rather than parsing that string.
