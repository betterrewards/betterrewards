# `@betterrewards/waffo`

[Waffo Pancake](https://waffo.ai) webhook verification, payload types, key and amount helpers, and
the checkout referral fields for a self-hosted [betterrewards](../../../README.md) instance.

Setup guide: <https://betterrewards.network/docs/connect-waffo>.

## How attribution works

1. On the integrating site's server, read the `betterrewards_referral` cookie and put it in the
   checkout session's `metadata`:

   ```ts
   import { readClickId, withReferral } from "@betterrewards/waffo";
   import { WaffoPancake } from "@waffo/pancake-ts";

   const waffo = new WaffoPancake({ merchantId, privateKey });
   const session = await waffo.checkout.createSession(
     withReferral(
       { productId: "PROD_…", currency: "USD", successUrl, allowPromotionCodes: true },
       readClickId(request.headers.get("cookie")),
     ),
   );
   // send the customer to session.checkoutUrl
   ```

   Waffo keeps the metadata on the order and repeats it in every webhook about it, renewals
   included. Sessions created with a store slug drop `metadata`, and a product link has no
   parameter for it, so those sales are credited by promotion code only. A product link takes the
   code as `?discount_code=<code>`, which applies it and locks it;
   `window.BetterRewards.getPromotionCode()` returns the referring partner's.

2. Connect the instance from **Admin → Waffo Pancake** with the merchant ID and the private key
   (and the store ID when there are several stores), or set `WAFFO_MERCHANT_ID`,
   `WAFFO_PRIVATE_KEY`, `WAFFO_STORE_ID` and `WAFFO_MODE`. Saving in the admin creates the webhook,
   imports the products and detects the key's environment.

3. Events are delivered to `https://<your-instance>/api/webhooks/billing/waffo`, signed with
   `x-waffo-signature: t=<ms>,v1=<Base64 RSA-SHA256>` over `<t>.<raw body>`.

## Signature: whose event is it?

Waffo signs every merchant's webhooks with the same two platform keys (test and production). A valid
signature proves Waffo sent the event, not that it is about this instance's store, so the instance
drops an event whose `storeId` is not the connected store. Deliveries older than 45 minutes are
refused, as in Waffo's SDK (retries keep the first timestamp); `(eventType, eventId)` is the dedupe
key. The dashboard's test events are signed with the test key on live stores too and are only
acknowledged.

## Events

- `order.completed` and `subscription.payment_succeeded` earn, on `chargedAmount` without its share
  of the tax. They name neither the product nor the discount code, so the instance reads the payment
  once from Waffo; if that read fails it answers 500 and Waffo delivers again.
- `subscription.activated` records a $0 payment for a free trial, which locks the referral. For any
  other subscription it is ignored: its payment earns.
- `subscription.canceled` ends the referral (`subscription.canceling` is still active).
- `refund.succeeded` reverses the refund's share, never more than the payment earned.
  `refund.failed` moved no money and is not needed.
- `chargeback.filed` reverses the commission; `chargeback.updated` restores it when the case is won,
  withdrawn or settled.

A plan change creates a new order for the same customer. The customer key is a hash of the customer's
email, which is what Waffo identifies them by, so the referral carries over.

## Discount codes

A program's discount is one coupon, and each partner gets a promotion code of it. Waffo counts a
coupon in billing periods: the program's months are converted using the shortest billing period among
the products it covers. A code turned off in Waffo cannot be turned on again, so the instance creates
it anew.

## Not verified against Waffo

- Chargebacks: the test environment cannot raise one. Statuses are matched from the documentation.
- Trials: their payloads follow the documentation and the first payment's shape.
- One test refund of `9.80` of a `49.00` payment (2026-12-31) was
  reported as `98.00`, by the webhook and the API alike, while Waffo's record of the request says
  `9.80`. It has not happened again: 19 other refunds were right, five of them of `9.80`. The amount
  Waffo reports is used, limited to the payment.

The rest was checked with real test payments: see [`e2e/sandbox/waffo.md`](../../../e2e/sandbox/waffo.md).

## Provider docs

- Webhooks and signatures: <https://docs.waffo.ai/api-reference/webhooks>
- Request signing: <https://docs.waffo.ai/api-reference/authentication>
- Checkout sessions: <https://docs.waffo.ai/integrate/sdks>
- Coupons: <https://docs.waffo.ai/api-reference/endpoints/coupons/create-coupon>, promotion codes:
  <https://docs.waffo.ai/api-reference/endpoints/promotion-codes/create-promotion-code>
- Chargebacks: <https://docs.waffo.ai/mor/chargebacks>
