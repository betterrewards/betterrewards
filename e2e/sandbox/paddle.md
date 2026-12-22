# Paddle Billing end-to-end run

The money path against a real Paddle Billing **sandbox** account, through the compose stack, the
setup page and a public tunnel:

1. The run creates a uniquely named product with a monthly and a one-time price in the sandbox through the API
   (`POST /products`, `POST /prices`) and opens the owner's Paddle setup page
   (`/admin/paddle`). Saving the sandbox API key validates it (`GET /event-types`), creates a
   notification destination through `POST /notification-settings` pointing at the tunnel's
   `/api/webhooks/billing/paddle` with the required events, stores its `endpoint_secret_key`
   encrypted, and imports the catalog (`GET /products?include=prices`). The script sets
   `APP_URL` to the tunnel URL for the run so the setup page builds the public destination URL.
2. The owner creates a 25% lifetime program with a 30-day hold and adds an approved partner.
   A visitor clicks the partner's link (`POST /api/track/click`), a sandbox customer is created,
   and a Paddle transaction for the price carries that click in
   `custom_data.betterrewards_referral`.
3. **Checkout.** Paddle Checkout is opened with Paddle.js (overlay) for the transaction and paid
   with Paddle's sandbox test card (`4242 4242 4242 4242`, any future expiry, CVV `100`); the spec
   fills the checkout frame, and clicks again when Paddle recalculates tax after the country and
   postcode. The real `transaction.completed` webhook arrives through the tunnel, the transaction
   is attributed to the click, and a pending 25% commission appears in the ledger. With
   `PADDLE_SANDBOX_INTERACTIVE=1` (headed) a person pays instead.
   Then a second visitor arrives at the owner's site (served by the test, with the instance's
   snippet and Paddle.js) from the partner's link and clicks a `paddle_button` that already has
   custom data: the snippet merges `betterrewards_referral` into `data-custom-data` before
   Paddle.js reads it, and the purchase earns for that click. Without a customer on the
   transaction, Paddle's checkout first asks for the email, country and postcode, then the card.
   A third buyer pays the one-time price in the overlay and earns the same way, with no
   subscription in Paddle.
4. The run refunds the first purchase and the one-time one in full through `POST /adjustments`
   (`action: refund`, `type: full`). Paddle sandbox auto-approves refunds about every ten minutes;
   when `adjustment.updated` with `status: approved` arrives, the pending commission is voided.
5. Cleanup deletes the notification destination and archives the prices and product. Sandbox
   transactions/adjustments remain in Paddle (financial records cannot be deleted).

First credentialed run: 2026-12-17, passed (all five steps, the refund approved in about three
minutes).

## Run

```sh
pnpm exec playwright install chromium   # once
PADDLE_SANDBOX_API_KEY=pdl_sdbx_… PADDLE_SANDBOX_CLIENT_TOKEN=test_… e2e/sandbox/paddle.sh
# without the client-side token only setup and the transaction run; to pay by hand (headed):
PADDLE_SANDBOX_INTERACTIVE=1 PADDLE_SANDBOX_API_KEY=… PADDLE_SANDBOX_CLIENT_TOKEN=… e2e/sandbox/paddle.sh
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running; extra arguments go to
# `playwright test` (e.g. --grep refund).
```

Quick tunnels are rate-limited after many runs. To use a Cloudflare named tunnel of your own,
set `E2E_TUNNEL_URL=https://<hostname>`, whose public hostname serves
`http://localhost:3300` (`E2E_APP_PORT` moves the app to another port), and
`E2E_TUNNEL_TOKEN=<tunnel token>` to run its connector here. The connector stays up between
runs (Cloudflare keeps routing to a stopped one for a while); `docker rm -f br-e2e-own-tunnel`
stops it.

The API key needs product read/write, price read, customer read/write, transaction read/write,
adjustment read/write, discount read/write and notification setting read/write. The client-side
token is only needed for the Paddle.js checkout and starts with `test_` in sandbox. The sandbox
account needs a **default payment link** (Checkout → Checkout settings), or Paddle refuses to
create transactions (`transaction_default_checkout_url_not_set`)
(<https://developer.paddle.com/sdks/sandbox>). Test cards:
<https://developer.paddle.com/sdks/sandbox> and
<https://developer.paddle.com/concepts/payment-methods/card>.

## Alternative deliveries

Paddle's webhook simulator can send real-signed synthetic events to a destination with
`traffic_source` `simulation` or `all`
(<https://developer.paddle.com/webhooks/simulator/test-webhooks>). A setup-created destination
uses `platform` traffic only; create a simulation destination by hand (or update one to `all`
in Paddle > Events > Notifications) when exercising the simulator. The hermetic browser gate
(`e2e/app/paddle.spec.ts`) instead signs deliveries locally, so no Paddle account is needed.

## API checks and replay fixtures

`e2e/api/paddle.sandbox.test.ts` exercises the client against the sandbox (key check, product
list, discount create/archive, notification destination create/delete) and skips when
`PADDLE_SANDBOX_API_KEY` is unset.

The replay recorder (`scripts/e2e-record/record.ts`, `apps/app/test/recorded/replay.ts`) does not
support `paddle` yet (it allows only `stripe`, `revenuecat`, `google_play` and `app_store`). To
record a Paddle fixture it would need `paddle` added to the recorder's provider allowlist and a
replay branch posting the recorded signed webhook deliveries to `ingestPaddleWebhook` with a
Paddle API stub or `allowApiReads` disabled; this phase does not change the recorder.

## CI

`.github/workflows/e2e-paddle.yml` runs this lifecycle and the sandbox API tests on demand and
weekly on schedule; it fails when the `PADDLE_SANDBOX_API_KEY` or `PADDLE_SANDBOX_CLIENT_TOKEN`
secret is missing.
