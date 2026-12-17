# Paddle Billing end-to-end run

The money path against a real Paddle Billing **sandbox** account, through the compose stack, the
setup page and a public tunnel:

1. The run creates a uniquely named product and monthly price in the sandbox through the API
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
3. **Interactive checkout harness.** Hosted Paddle Checkout is opened with Paddle.js in a headed
   browser using `Paddle.Sandbox` and the transaction id; a human enters Paddle's sandbox test
   card (`4242 4242 4242 4242`, any future expiry, CVV `100`, cardholder `Paddle Buyer`). The
   real `transaction.completed` webhook arrives through the tunnel, the transaction is attributed
   to the click, and a pending 25% commission appears in the ledger. This step is not automated
   in CI (Paddle's hosted checkout frame is not driven); run it locally with
   `PADDLE_SANDBOX_INTERACTIVE=1` and a Chromium installed.
4. The run creates a full refund adjustment through `POST /adjustments` (`action: refund`,
   `type: full`). Paddle sandbox auto-approves refunds about every ten minutes; when
   `adjustment.updated` with `status: approved` arrives, the pending commission is voided.
5. Cleanup deletes the notification destination and archives the price and product. Sandbox
   transactions/adjustments remain in Paddle (financial records cannot be deleted).

## Run

```sh
pnpm exec playwright install chromium   # once
PADDLE_SANDBOX_API_KEY=pdl_sdbx_… e2e/sandbox/paddle.sh
# interactive checkout + refund (headed browser; PADDLE_SANDBOX_CLIENT_TOKEN is a test_… token):
PADDLE_SANDBOX_API_KEY=pdl_sdbx_… PADDLE_SANDBOX_CLIENT_TOKEN=test_… \
PADDLE_SANDBOX_INTERACTIVE=1 e2e/sandbox/paddle.sh
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running; extra arguments go to
# `playwright test` (e.g. --grep refund).
```

The API key needs product read/write, price read, customer read/write, transaction read/write,
adjustment read/write, discount read/write and notification setting read/write. The client-side
token is only needed for the interactive Paddle.js checkout and starts with `test_` in sandbox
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

`.github/workflows/e2e-paddle.yml` runs the automated setup/catalog checks and the sandbox API
tests on demand and weekly on schedule; it skips with a notice when `PADDLE_SANDBOX_API_KEY` is
missing. The interactive checkout/refund lifecycle is a local harness and is not run in CI.
