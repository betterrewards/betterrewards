# `@betterrewards/creem`

Creem webhook verification, payload types, key and amount helpers, and the checkout referral
fields for a self-hosted [betterrewards](../../../README.md) instance.

Setup guide: <https://betterrewards.network/docs/connect-creem>.

## How attribution works

1. On the integrating SaaS site, read the `betterrewards_referral` cookie with `readClickId` and
   add it to checkout creation with `withReferral` (or `referralMetadata` for a pre-created
   customer):

   ```ts
   import { readClickId, withReferral } from "@betterrewards/creem";

   const clickId = readClickId(request.headers.get("cookie"));
   const checkout = await fetch("https://test-api.creem.io/v1/checkouts", {
     method: "POST",
     headers: { "x-api-key": process.env.CREEM_API_KEY!, "content-type": "application/json" },
     body: JSON.stringify(
       withReferral(
         {
           product_id: "prod_…",
           success_url: "https://saas.example.com/success",
         },
         clickId,
       ),
     ),
   });
   ```

   Creem carries checkout `metadata` onto the checkout and the resulting subscription events, so
   renewals inherit the click without another cookie read. A discount code applied at checkout
   appears as `discount.id` (`dis_…`); the instance maps an active `promotion_codes.external_id`
   to its partner, and the partner from a code beats a click.

   Hosted payment links (`creem.io/payment/prod_…`, test mode `creem.io/test/product/prod_…`)
   take checkout metadata as `?metadata[betterrewards_referral]=<click id>`; the browser snippet
   adds it to those links automatically. Checked against a test-mode link: the value reached the
   checkout's `metadata`.

2. Connect the instance from **Admin → Creem** (or set `CREEM_API_KEY` and
   `CREEM_WEBHOOK_SECRET`). `creem_test_` keys use `https://test-api.creem.io/v1`. Live keys are
   plain `creem_…` and use `https://api.creem.io/v1`; the setup page asks both environments, and
   from `CREEM_API_KEY` such a key is treated as live. A restricted key needs `products:read`,
   `customers:read`, `webhooks:read` and `webhooks:write`, plus `discounts:read` and
   `discounts:write` for customer discounts. The setup page
   validates the key through `GET /v1/products/search` and creates a webhook endpoint through
   `POST /v1/webhooks` (or accepts a signing secret pasted for an endpoint the owner created in
   the dashboard).

3. Events are delivered to `https://<your-instance>/api/webhooks/billing/creem`, signed with
   `creem-signature`, a hex HMAC-SHA256 of the raw body with the webhook secret.

### Required webhook events

`checkout.completed`, `subscription.paid`, `subscription.trialing`, `subscription.update`,
`subscription.canceled`, `subscription.expired`, `refund.created`, `dispute.created`.

- One-time products earn from `checkout.completed` (the order's transaction id is the payment key).
- Subscriptions earn from `subscription.paid` for the first payment and every renewal;
  `checkout.completed` for a subscription is ignored so its first payment is not counted twice.
- `subscription.trialing` records a $0 payment that locks the referral without earning; the first
  `subscription.paid` after the trial earns. A paid trial's checkout charge is not commissioned
  by this integration (`// Unverified:` Creem's docs do not say whether a paid trial fee also
  fires `subscription.paid` with the trial transaction).
- `subscription.expired` / `subscription.canceled` end the referral at the period end or
  `canceled_at`; a later subscription payment for the same customer follows the resubscribe rules.
- `subscription.update` keeps the referral (product changes earn on the charged amount reported by
  `subscription.paid`, including proration charges).
- `refund.created` is sent once a refund reaches `succeeded`; its gross `refund_amount` is scaled
  to the pre-tax paid amount so partial refunds reverse the commission's share.
- `dispute.created` appends a reversible reversal for the disputed amount.
- Everything else (`subscription.active`, `subscription.paused`, `subscription.scheduled_cancel`,
  `subscription.past_due`, `subscription.unpaid`, credits events, unknown events) is ignored.

### Refunds and disputes not available

Creem documents no `refund.failed` event (the refund webhook is only `refund.created`, sent after
success) and no `dispute.won`/`dispute.lost` event (only `dispute.created` exists in the Webhooks
guide and the `WebhookEventType` enum), so a failed refund does not restore a commission and a
won dispute is not modelled.

### Signature and replay notes

Creem's signature covers the raw body with no signed timestamp header, so stale deliveries cannot
be rejected by the signature. Deduplication uses the event `id` stored in `billing_events`;
automatic retries keep the same `id`, while a manual resend from the dashboard gets a new `id`
and `created_at` (so it is processed as a new event — payments are still idempotent through the
transaction payment key).

### Not supported or unverified

- No signed timestamp: there is no "stale timestamp" rejection for Creem.
- No refund-failed or dispute won/lost events (see above).
- `// Unverified:` paid-trial checkout fees are not earned until Creem confirms which event
  carries them.
- `// Unverified:` disabling a promotion code deletes its Creem discount (Creem discounts have no
  active/inactive toggle and cannot be restored once deleted).

## Provider docs

- Webhooks and signatures: <https://docs.creem.io/code/webhooks>
- API introduction / authentication / base URLs: <https://docs.creem.io/api-reference/introduction>
- Webhook endpoints API: <https://docs.creem.io/api-reference/endpoint/create-webhook>,
  <https://docs.creem.io/api-reference/endpoint/list-webhooks>,
  <https://docs.creem.io/api-reference/endpoint/get-webhook-secret>,
  <https://docs.creem.io/api-reference/endpoint/update-webhook>,
  <https://docs.creem.io/api-reference/endpoint/delete-webhook>
- Checkout creation and metadata: <https://docs.creem.io/api-reference/endpoint/create-checkout>
- Products and prices: <https://docs.creem.io/api-reference/endpoint/search-products>,
  <https://docs.creem.io/api-reference/endpoint/list-product-prices>
- Discounts: <https://docs.creem.io/features/discounts>,
  <https://docs.creem.io/api-reference/endpoint/create-discount-code>,
  <https://docs.creem.io/api-reference/endpoint/get-discount-code>,
  <https://docs.creem.io/api-reference/endpoint/search-discounts>,
  <https://docs.creem.io/api-reference/endpoint/update-discount-code>,
  <https://docs.creem.io/api-reference/endpoint/delete-discount-code>
- Transactions: <https://docs.creem.io/api-reference/endpoint/get-transaction>
- Customers: <https://docs.creem.io/api-reference/endpoint/get-customer>
- Subscriptions, trials, upgrades and refunds:
  <https://docs.creem.io/features/subscriptions/introduction>,
  <https://docs.creem.io/features/subscriptions/managing>,
  <https://docs.creem.io/features/subscriptions/refunds-and-cancellations>,
  <https://docs.creem.io/features/trials>,
  <https://docs.creem.io/api-reference/endpoint/upgrade-subscription>
- Test mode: <https://docs.creem.io/getting-started/test-mode>
