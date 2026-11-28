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

Exposes `window.BetterRewards = { ready, getClickId(), getReferral(), getPromotionCode() }`.
