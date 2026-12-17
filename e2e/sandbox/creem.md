# Creem end-to-end run

The money path against a real Creem **test-mode** account, through the compose stack and a
public tunnel:

1. The run creates a one-time product in the Creem sandbox through `POST /v1/products`.
2. The owner signs in, opens **Admin → Creem**, enters the sandbox API key and saves. The
   setup page validates the key (`GET /v1/products/search`), creates a webhook endpoint through
   `POST /v1/webhooks` pointing at the tunnel's `/api/webhooks/billing/creem`, stores its signing
   secret and imports the product catalog.
3. A program, partner and click are seeded, and a checkout is created through the API with
   `metadata.betterrewards_referral` set to the click id.
4. The browser opens the hosted checkout and pays with Creem's test card
   (`4111 1111 1111 1111`). The signed Creem webhooks `checkout.completed` (and the
   subscription events, when a recurring product is used) reach the instance through the tunnel;
   the ledger records the pending commission.
5. The run refunds the transaction through `POST /v1/refunds`; `refund.created` reverses or voids
   the commission, and the ledger is checked again. The webhook endpoint and product are cleaned
   up.

### Hosted checkout

The hosted checkout is a third-party page whose card-field selectors are not guaranteed stable.
The spec first tries the documented card inputs (`autocomplete="cc-number"`, `cc-exp`,
`cc-csc`) and a pay button; if the form is not recognised, run with `CREEM_INTERACTIVE=1` to
open the checkout URL and complete the payment by hand while the run waits for the webhook.
This automation path is `// Unverified:` until a real sandbox run confirms the hosted form's
markup.

### Replay fixtures

`scripts/e2e-record` and `apps/app/test/recorded/record.ts` only know `stripe`, `revenuecat`,
`google_play` and `app_store` (`Provider` union, `WEBHOOK_PATH` replay and setup). Creem would
need the recorder to accept `creem` as a webhook provider, add `creem` to the replay test's
provider list (the shared `postWebBillingWebhook`/signature path already exists) and add the
Creem sandbox API calls to replay; `e2e/sandbox/creem.sh` therefore notes and skips
`RECORD_FIXTURE` for now.

## Run

```sh
pnpm exec playwright install chromium   # once
CREEM_SANDBOX_API_KEY=creem_test_… e2e/sandbox/creem.sh
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running; CREEM_INTERACTIVE=1 completes
# the hosted checkout by hand; extra arguments go to `playwright test`.
```

The key needs read/write access to products, discounts and webhooks (the setup page creates
and deletes the endpoint and imports products/prices).

## CI

`.github/workflows/e2e-creem.yml` runs the sandbox API checks and this lifecycle on demand and
weekly, and skips with a notice when `CREEM_SANDBOX_API_KEY` is missing.
