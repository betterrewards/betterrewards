# `@betterrewards/web`

First-party browser tracking snippet (`br.js`) served by your self-hosted
[betterrewards](../../../README.md) instance at `/v1/br.js`.

## Usage

```html
<script async src="https://rewards.example.com/v1/br.js"></script>
```

Optional attributes:
- `data-domain="example.com"` — pin the first-party cookie domain.
- `data-params="ref,fpr"` — accept legacy referral query parameters alongside `via`.
- `data-outbound="app.example.io"` — carry `?betterrewards_referral=<id>` across outbound links to your other domains.
- `data-stripe="false"` — disable automatic `client_reference_id` decoration on Stripe Payment Links (`buy.stripe.com`) and `<stripe-pricing-table>` elements.
- `data-checkout="false"` — disable the same for the other web payment providers' hosted checkouts. By default, on a click: Polar Checkout Links (`buy.polar.sh/…`, or the API's `/v1/checkout-links/…/redirect`) get `?reference_id=<click id>`, Creem payment links (`creem.io/payment/prod_…`) get `?metadata[betterrewards_referral]=<click id>`, Dodo Payments payment links (`checkout.dodopayments.com/buy/…`) get `?metadata_betterrewards_referral=<click id>`, and Paddle.js `.paddle_button` elements get `betterrewards_referral` in their `data-custom-data` (other keys are kept). A value you set yourself that is not a click id is never replaced.

Exposes `window.BetterRewards = { ready, getClickId(), getReferral(), getPromotionCode(), identify() }`.

Call `identify` when a user signs up or signs in, with your own user id:

```js
await window.BetterRewards?.identify(user.id, { signup: true }); // after sign-up
await window.BetterRewards?.identify(user.id); // after sign-in
```

The user then counts for the referring partner in Analytics (users, and of those, sign-ups), and a purchase your mobile app later makes in the App Store or Google Play with the same user id is credited to that partner too. It does nothing without a referral in this browser. Checkouts still take the click id in their metadata (`betterrewards_referral`; Paddle: `custom_data`).
