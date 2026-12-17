# `@betterrewards/polar`

Polar helpers for a self-hosted [betterrewards](../../../README.md) instance: Standard Webhooks
signature verification, structural payload types, event classification, key helpers and the
referral fields for Polar Checkout Sessions.

Setup guide: <https://betterrewards.network/docs/connect-polar>.

## How attribution works

Create a **Checkout Session** from your backend with the click id in `metadata` (copied to the
order and the subscription, so renewals keep it) and `customer_metadata` (stored on the customer
as a fallback):

```ts
import { readClickId, withReferral } from "@betterrewards/polar";

const clickId = readClickId(request.headers.get("cookie"));
const checkout = await polar.checkouts.create(
  withReferral(
    {
      products: [productId],
      external_customer_id: userId,
      success_url: "https://example.com/billing?checkout_id={CHECKOUT_ID}",
    },
    clickId,
  ),
);
redirect(checkout.url);
```

`withReferral` writes `betterrewards_referral` into both `metadata` and `customer_metadata`.

Polar **Checkout Links** only accept `reference_id` and UTM query parameters on their URL. Polar
copies `reference_id` into the checkout's `metadata` (and from there to the order and the
subscription), so the instance also reads a click id from `metadata.reference_id`. The browser
snippet appends `?reference_id=<click id>` to Checkout Links (`buy.polar.sh/…`, or the API's
`/v1/checkout-links/…/redirect`) automatically; a `reference_id` you set yourself that is not a
click id is left alone and never treated as one. Checked against a sandbox link: the value reached
the checkout session's `metadata.reference_id`.
`customer.external_id` is your own user id, not a click id, and is not treated as one.

Partner discount codes are matched by the `discount_id` on the paid order (the discount created
from the program's coupon template with that partner's code). A code wins over a click, as with
Stripe.

## Webhooks

Point Polar at `https://<your-instance>/api/webhooks/billing/polar` (the setup page creates or
reuses this endpoint and stores its signing secret through the Polar API). Signatures follow
[Standard Webhooks](https://www.standardwebhooks.com): `webhook-id`, `webhook-timestamp` and
`webhook-signature` over `${id}.${timestamp}.${body}`. The `webhook-id` header is Polar's event
id and is the deduplication key.

Polar endpoints created before **2026-09-08** used Polar's original HMAC: the key is the UTF-8
bytes of the full `whsec_…` string. `verifyPolarWebhook` tries the Standard Webhooks base64 key
first and falls back to the legacy UTF-8 key automatically, so either endpoint works without a
setting.

Required events: `order.paid`, `refund.created`, `refund.updated`, `dispute.created`,
`dispute.updated`, `subscription.updated`, `subscription.revoked`.

- `order.paid` creates the referral and records earnings for one-time purchases and every
  subscription charge (`billing_reason` `purchase`, `subscription_create`, `subscription_cycle`,
  `subscription_update`). A $0 order locks the referral without earning.
- `refund.created` / `refund.updated` with status `succeeded` reverse the refunded share (net
  of tax); `failed` and `canceled` restore it. `order.refunded` is ignored to avoid double
  counting.
- `dispute.created` / `dispute.updated`: open disputes (`needs_response`, `under_review`) append
  a reversible reversal, `won` restores only that dispute's share, and `lost` leaves it in
  place. `early_warning` and `prevented` are ignored (`prevented` refunds arrive as refunds).
- `subscription.updated` keeps the referral and refreshes its period; `subscription.revoked`
  ends it.

## Provider docs relied on

- API base URLs, auth and pagination: <https://polar.sh/docs/api-reference/introduction>
- Webhook delivery, headers and the legacy secret: <https://polar.sh/docs/integrate/webhooks/delivery>
- Webhook events: <https://polar.sh/docs/api-reference/2026-10/order_paid>, `/refund_created`,
  `/refund_updated`, `/dispute_created`, `/dispute_updated`, `/subscription_updated`,
  `/subscription_revoked` (under <https://polar.sh/docs/api-reference>)
- Orders and billing reasons: <https://polar.sh/docs/features/orders>, <https://polar.sh/docs/concepts/orders-and-subscriptions>
- Refunds: <https://polar.sh/docs/features/refunds>
- Disputes and statuses: <https://polar.sh/docs/features/disputes>
- Checkout Sessions metadata: <https://polar.sh/docs/features/checkout/session>
- Checkout Links limits: <https://polar.sh/docs/features/checkout/links>
- Discounts: <https://polar.sh/docs/features/discounts>
- Sandbox test card: <https://polar.sh/docs/integrate/sandbox>
