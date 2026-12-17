# Polar end-to-end run

The money path against a real Polar **sandbox** environment, through the compose stack and the
UI: the owner connects Polar on `/admin/polar` by pasting a sandbox access token (the setup page
detects the environment, creates a webhook endpoint through the Polar API pointing at the
instance's public tunnel, stores its secret and imports the catalog); the owner creates a 25%
lifetime program with a 30-day hold and adds a partner; a visitor's click is recorded through
the partner's `?via=` code; a **Checkout Session** is created through the Polar API with
`metadata.betterrewards_referral`; the
checkout is paid with Stripe's test card `4242 4242 4242 4242`, any future expiry and any CVC;
Polar's real `order.paid` webhook arrives over the tunnel, the commission is recorded; the
order is refunded through `POST /v1/refunds/` and the real `refund.created` webhook voids the
pending commission. Then a second visitor arrives at the owner's site (served by the test, with
the instance's snippet) from the partner's link and clicks a **Checkout Link** created through the
API: the snippet adds `?reference_id=<click id>`, the visitor pays, and the order's commission is
credited to that click.

The hosted checkout DOM is automated in `polar.spec.ts` (email, name, the billing address a US
card needs, the Stripe card iframe and Pay now) because Polar controls that page. Polar refuses
buyer emails whose domain takes no mail, so the buyers use `@mailinator.com`. If Polar changes
the page, run the checkout step by hand: open the printed `checkout.url`, pay with the test card
and leave the owner page signed in; the spec's poll waits for the ledger, then the refund step
continues. First credentialed run: 2026-12-17, passed.

## Run

```sh
POLAR_SANDBOX_ACCESS_TOKEN=polar_oat_… POLAR_SANDBOX_PRODUCT_ID=<product uuid> \
  e2e/sandbox/polar.sh
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running.
```

Quick tunnels are rate-limited after many runs. To use a Cloudflare named tunnel of your own,
set `E2E_TUNNEL_URL=https://<hostname>`, whose public hostname serves
`http://localhost:3400` (`E2E_APP_PORT` moves the app to another port), and
`E2E_TUNNEL_TOKEN=<tunnel token>` to run its connector here. The connector stays up between
runs (Cloudflare keeps routing to a stopped one for a while); `docker rm -f br-e2e-own-tunnel`
stops it.

The token needs access to products, orders, refunds, discounts and webhooks in the sandbox.
`POLAR_SANDBOX_PRODUCT_ID` is a product in that sandbox organization with a fixed price (no
trial) available in checkout. The script opens a Cloudflare quick tunnel (falling back to
`localhost.run`) and sets the stack's `APP_URL` to it so Polar can deliver webhooks.

`e2e/api/polar.sandbox.test.ts` (`pnpm test:sandbox polar`) additionally checks the API client
against the sandbox: token verification, catalog, creating/finding/disabling/deleting a unique
discount, and creating/deleting a webhook endpoint. It skips unless
`POLAR_SANDBOX_ACCESS_TOKEN` is set.

## Recorded replays

`e2e/sandbox/polar.sh` forwards webhook deliveries through the same recording proxy as the
Stripe suite when `RECORD_FIXTURE` is set. The recorded-fixture recorder/replay does not know
the `polar` provider yet: `apps/app/test/recorded/replay.ts` needs `"polar"` in its `Provider`
union and a branch that seeds the stored Polar credentials and posts the recorded body through
`ingestPolarWebhook` (the proxy preserves the `webhook-id`/`webhook-timestamp`/
`webhook-signature` headers, but replay would re-sign with a test secret), and
`apps/app/test/recorded/record.ts` needs `polar` accepted as `PROVIDER` and the webhook path
wired; the test needs no provider API reads for Polar's inline path. Those files are shared and
were not changed here.

## CI

`.github/workflows/e2e-polar.yml` runs `pnpm test:sandbox polar` and `e2e/sandbox/polar.sh` on
demand, weekly on schedule and daily when Polar paths change on `main`. It reads
`POLAR_SANDBOX_ACCESS_TOKEN` and `POLAR_SANDBOX_PRODUCT_ID` from repository secrets and skips
with a notice when either is missing.
