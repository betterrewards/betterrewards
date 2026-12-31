# Waffo Pancake end-to-end run

The money path against a real Waffo Pancake store in its **test** environment, through the compose
stack and the UI. The owner saves the merchant ID, the private key and the store ID on
`/admin/waffo`; betterrewards checks them, creates the store's webhook at
`<public tunnel URL>/api/webhooks/billing/waffo` and imports the products. Then:

1. A 20% program with a 10% customer discount is created, which creates a coupon in Waffo, and a
   partner, who gets a promotion code of it.
2. A visitor arrives from the partner's link and pays the one-time product through a checkout
   session with `metadata.betterrewards_referral`. `order.completed` earns for the click.
3. Another buyer subscribes with the partner's code and no click.
   `subscription.payment_succeeded` earns for the code, on the discounted price.
4. Five minutes later $5 of the first payment is refunded through the API. `refund.succeeded`
   takes its share of the commission back.

The hosted checkout takes Waffo's test card `4576 7500 0000 0110`, any future expiry and CVV. If
Waffo changes the page, run with `PWDEBUG=1` and update `payHostedCheckout` in `waffo.spec.ts`.

First credentialed run: 2026-12-31, passed. Seen in that environment:

- A refund asked for seconds after its payment stays `processing` until the next half hour (hence
  the wait).
- Once, a refund of `9.80` of a `49.00` payment was recorded as `98.00`. It could not be reproduced:
  19 other refunds, five of them of `9.80`, were right.
- One refund per payment: a second one is refused.

Renewals can only be simulated in the dashboard (Test mode → Subscriptions → the subscription →
"Simulate renewal success" or "Simulate renewal failure"), so the suite does not cover them. Checked
by hand on 2027-01-01 with a program that pays for 12 months:

- A renewal earns for the partner of the first payment, by click or by code. With a program that
  pays on the first payment only, it earns nothing.
- With a three-month discount, the first three payments earned on the discounted price and the
  fourth on the full price.
- A failed renewal earned nothing; the payment that recovered it earned.
- A $5 refund of a renewal took its share back, and "Cancel immediately" ended the referral's
  subscription.

Not checked live, only in `apps/app/test/integration/waffo.test.ts`: trials, and chargebacks (the
test environment has none).

## Run

```sh
pnpm exec playwright install chromium   # once
WAFFO_SANDBOX_MERCHANT_ID=MER_… WAFFO_SANDBOX_PRIVATE_KEY=… e2e/sandbox/waffo.sh
```

The store needs an active one-time product and an active monthly subscription product, with USD
prices. `WAFFO_SANDBOX_STORE_ID` picks one of several stores. `SKIP_BUILD=1`, `KEEP=1` and a tunnel
of your own (`E2E_TUNNEL_URL`) work as in [dodo.md](dodo.md).

The run removes its webhook and deactivates its coupon. The subscription it buys stays in the test
store, and so do the coupon and the payments: Waffo cannot delete them.

## API sandbox checks

`pnpm test:sandbox waffo` (`e2e/api/waffo.sandbox.test.ts`) checks the client against the test API
without a browser: the key and its environment, the catalog, promotion codes and webhooks. It takes
the same variables and skips without them.

Neither runs in CI yet: that needs a test key among the repository's secrets.
