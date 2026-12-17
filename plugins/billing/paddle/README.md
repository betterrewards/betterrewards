# `@betterrewards/paddle`

Paddle Billing helpers for a self-hosted [betterrewards](../../../README.md) instance:
Paddle-Signature verification, payload types, key helpers and the referral checkout fields.

Setup guide: <https://betterrewards.network/docs/connect-paddle>.

## How attribution works

- Pass the click id in the checkout transaction's `custom_data["betterrewards_referral"]`.
  `withReferral(params, clickId)` adds it to a transaction payload and `referralMetadata(clickId)`
  returns the same object for Paddle.js Checkout's `customData`. Paddle copies transaction
  `custom_data` to the created subscription and to renewals, upgrades and one-off charges, so
  renewals keep crediting the same partner without a cookie.
  Docs: <https://developer.paddle.com/build/transactions/custom-data>,
  <https://developer.paddle.com/api-reference/about/custom-data/>.
- Paddle.js HTML checkouts (elements with the `paddle_button` class) need no code: the browser
  snippet adds `betterrewards_referral` to the element's `data-custom-data` when it is clicked,
  before Paddle.js reads its data attributes (Paddle.js reads them in its own click handler).
  Paddle payment links (`?_ptxn=`) take no custom data in the URL; create the transaction with
  `custom_data` on your server instead.
- A discount id used at checkout (`discount_id`) is matched against the instance's saved partner
  promotion codes; a code beats a click.
- Customer email for self-referral blocking is read with `GET /customers/{id}` when the payment
  has no referral yet.

## Webhooks

Paddle sends `Paddle-Signature: ts=<unix>;h1=<hex>` over `${ts}:${rawBody}` with HMAC-SHA256
hex, keyed with the notification destination's secret key string. Several `h1` values can be
present during rotation. The verifier checks the timestamp within tolerance and any `h1`.
Docs: <https://developer.paddle.com/webhooks/about/signature-verification>,
<https://developer.paddle.com/webhooks/about/how-webhooks-work>.

Subscribe the destination to:

- `transaction.completed` (first payments, renewals, proration charges and $0 trials):
  <https://developer.paddle.com/webhooks/transactions/transaction-completed>
- `adjustment.created` and `adjustment.updated` (approved refunds, chargebacks and reversals;
  refunds are counted only once `approved`, `chargeback_reverse` restores a won dispute):
  <https://developer.paddle.com/webhooks/adjustments/adjustment-created>,
  <https://developer.paddle.com/webhooks/adjustments/adjustment-updated>
- `subscription.updated` (item/tier changes and scheduled changes):
  <https://developer.paddle.com/webhooks/subscriptions/subscription-updated>
- `subscription.canceled` (effective cancellation ends the referral):
  <https://developer.paddle.com/webhooks/subscriptions/subscription-canceled>

Amounts in webhook payloads are strings in the currency's lowest denomination
(`"5000"` is $50.00; JPY has no decimal places). Docs:
<https://developer.paddle.com/api-reference/about/data-types>,
<https://developer.paddle.com/concepts/sell/supported-currencies>.

Use Paddle's webhook simulator (<https://developer.paddle.com/webhooks/simulator/test-webhooks>)
or a manually created notification destination to send test deliveries, or sign deliveries
locally for the browser gate.

## API notes

- Base URLs `https://sandbox-api.paddle.com` (sandbox keys contain `_sdbx`) and
  `https://api.paddle.com` (live keys contain `_live`); `Authorization: Bearer <key>`.
  Docs: <https://developer.paddle.com/api-reference/about/>,
  <https://developer.paddle.com/sdks/sandbox>.
- Notification destinations: `POST /notification-settings` returns `endpoint_secret_key`;
  `PATCH`/`GET`/`DELETE /notification-settings/{id}` update, read and remove them.
  Docs: <https://developer.paddle.com/api-reference/notification-settings/create-notification-setting>,
  <https://developer.paddle.com/api-reference/notification-settings/update-notification-setting>,
  <https://developer.paddle.com/api-reference/notification-settings/get-notification-setting>,
  <https://developer.paddle.com/api-reference/notification-settings/delete-notification-setting>.
- Discounts are one entity per code: `POST /discounts` with `type: "percentage"`, `amount`,
  `code`, `recur`, `maximum_recurring_intervals` and `restrict_to`; `PATCH /discounts/{id}` with
  `status: "archived"` disables it; `GET /discounts` filters by `code`; duplicate codes answer
  `409 discount_code_conflict` (<https://developer.paddle.com/errors/discounts/discount_code_conflict>).
  Docs: <https://developer.paddle.com/api-reference/discounts/create-discount>,
  <https://developer.paddle.com/api-reference/discounts/update-discount>,
  <https://developer.paddle.com/api-reference/discounts/list-discounts>,
  <https://developer.paddle.com/api-reference/discounts/get-discount>.
- Products and prices: `GET /products?include=prices` (<https://developer.paddle.com/api-reference/products/list-products>).
- Customer email: `GET /customers/{id}` (<https://developer.paddle.com/api-reference/customers/get-customer>).
- Errors are `{ error: { code, detail, documentation_url }, meta: { request_id } }`
  (<https://developer.paddle.com/api-reference/about/>,
  <https://developer.paddle.com/errors/shared/invalid_token>).
