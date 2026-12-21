# Dodo Payments end-to-end run

The money path against a real Dodo Payments **test-mode** account, through the compose stack and
the UI: the owner saves their `dodo_test_…` key on `/admin/dodo`; betterrewards validates it with
`GET /me`, creates a webhook endpoint at `<public tunnel URL>/api/webhooks/billing/dodo` with the
required events (the app's `APP_URL` is the Cloudflare quick tunnel) and stores its signing
secret. A 20% lifetime program and an approved partner are created, a click is recorded, and a
Dodo checkout session is created with `metadata.betterrewards_referral=<clickId>` and opened in
the Playwright browser. The customer pays with Dodo's test card `4242 4242 4242 4242`, expiry
`06/32`, CVV `123` (https://docs.dodopayments.com/miscellaneous/testing-process). Test-mode
refunds also draw from the test account's balance (https://docs.dodopayments.com/features/transactions/refunds),
so the account needs enough test balance for the refund step. Dodo delivers
the real `payment.succeeded` webhook over the tunnel, the pending commission appears for the
partner, and a refund created through the API (`POST /refunds`) delivers `refund.succeeded`, which
voids the pending commission before approval.

Hosted checkout is Dodo's own page: a session prefills and locks the email, a payment link asks
for it; the card, cardholder name, country, postal code and **Pay Now** are in the card iframe.
The cardholder name must be letters only (a digit, as in "E2E", keeps the form incomplete).
After the refund, a second visitor arrives at the owner's site (served by the test, with the
instance's snippet) from the partner's link and clicks the product's payment link
(`test.checkout.dodopayments.com/buy/<id>`): the snippet adds
`?metadata_betterrewards_referral=<click id>`, and the payment earns for that click. If Dodo
changes its hosted-checkout markup or adds a challenge, run with `PWDEBUG=1` and update the
selectors in `dodo.spec.ts`. First credentialed run: 2026-12-17, passed. Hosted checkout cannot
be made deterministic for trials/plan changes without waiting for billing cycles; renewals,
disputes, trials and promotion codes are covered hermetically in
`apps/app/test/integration/dodo.test.ts`.

The run creates a one-time product `br-e2e-<run>` in the test account unless
`DODO_TEST_PRODUCT_ID` is set, and archives it at the end (test-mode refunds/charges stay in the
account, as Stripe's do). Every call uses the test base `https://test.dodopayments.com`.

## Run

`e2e/sandbox/dodo.sh` builds the image, starts the compose stack (`br-e2e-dodo`), opens a
Cloudflare quick tunnel (`cloudflared tunnel --url`, run in Docker like the Stripe CLI), points
the app's `APP_URL` at it, runs `dodo.spec.ts` (Playwright project `dodo` in
`e2e/playwright.config.ts`), prints logs on failure and removes everything.

```sh
pnpm exec playwright install chromium   # once
DODO_TEST_API_KEY=dodo_test_… e2e/sandbox/dodo.sh
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running; extra arguments go to
# `playwright test` (e.g. --grep refund).
```

Quick tunnels are rate-limited after many runs. To use a Cloudflare named tunnel of your own,
set `E2E_TUNNEL_URL=https://<hostname>`, whose public hostname serves
`http://localhost:3400` (`E2E_APP_PORT` moves the app to another port), and
`E2E_TUNNEL_TOKEN=<tunnel token>` to run its connector here. The connector stays up between
runs (Cloudflare keeps routing to a stopped one for a while); `docker rm -f br-e2e-own-tunnel`
stops it.

The key needs product, payment, subscription, refund, dispute and webhook endpoint access
(`GET /me`, `/products`, `/discounts`, `/webhooks`, `/checkouts`, `/payments`, `/refunds`).

## API sandbox checks

`e2e/api/dodo.sandbox.test.ts` exercises the client against the test API without a browser:
key/mode detection, catalog listing, creating/updating/disabling/deleting a uniquely named
discount, and creating/reading/deleting a webhook endpoint (cleaned up). It skips when
`DODO_SANDBOX_API_KEY` and `DODO_TEST_API_KEY` are both unset.

## CI

`.github/workflows/e2e-dodo.yml` runs it and the sandbox API
checks (`pnpm test:sandbox dodo`) on demand (Actions → Dodo Payments end-to-end → Run
workflow), weekly on schedule (Monday 04:00 UTC), and daily when Dodo-related paths changed on
`main`. It reads `DODO_TEST_API_KEY` from secrets and fails when it is missing.

## Replay fixtures

The recorder (`apps/app/test/recorded/record.ts` / `replay.ts`) currently supports `stripe`,
`revenuecat`, `google_play` and `app_store` only. Recording a Dodo replay would need: add `"dodo"`
to the `Provider` union in `replay.ts` and the allowed list in `record.ts`; replay verified Dodo
deliveries through `postWebBillingWebhook`/`verifyDodoWebhook` with a fixed `DODO_WEBHOOK_SECRET`
(no API reads are needed for payments/refunds/disputes; stub `getSubscription` only if a fixture
omits metadata); add `dodo` to `snapshotSetup`'s credential-free setup and the `PROVIDER` env
check. This run does not record a fixture; the hermetic integration suite covers the lifecycle.
