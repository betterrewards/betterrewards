# Stripe end-to-end run

The money path against a real Stripe **test-mode** account, through the compose stack and the
UI: the owner creates a program with a 10% customer discount (Stripe coupon) and adds a
partner (Stripe promotion code, welcome email); the partner enters a payout method; a click is
recorded and its id written onto a Stripe customer, as the SDK does; an invoice payment is
attributed to the click and a subscription to the promotion code; the scheduled job approves
both commissions; a refund after approval leaves them unchanged; the owner creates a payout
batch, the CSV carries the payout method, marking it paid settles the commissions and emails
the partner. Two one-time payments follow: a Checkout Session (`mode: payment`), which earns once
although Stripe reports it as `checkout.session.completed` and `payment_intent.succeeded`, and
whose partial and final refunds reverse the commission; and a PaymentIntent without Checkout.

It then runs the rest of the order lifecycle under a 30-day hold, so commissions stay pending:
subscriptions on a Stripe test clock renew under each commission duration (every payment, first
payment only, 2 months), an upgrade mid-period earns on what its proration invoice charges
(net of the credit for unused time) and then on the new price, a 7-day free trial's $0 invoice
earns nothing and records no referral
while its first paid invoice earns (even under first payment only), a trial cancelled before it
ends is never charged, a full and a half refund before approval void and partly reverse the
commission, cancelling the subscription records the end on the referral, and a dispute
(`pm_card_createDispute`) reverses its commission even though Stripe delivers it before the
payment's `invoice.paid`; winning it (test mode's `winning_evidence`) voids the reversal.

No browser opens Checkout's hosted page: Stripe shows an hCaptcha challenge to automated ones.
The Checkout Session is paid with the API call `stripe trigger checkout.session.completed` uses.

Every Stripe object it creates is named `br-e2e-<run>` and removed or deactivated at the end
(invoices, charges and refunds cannot be deleted in Stripe and stay in test data). The Stripe
account's other webhook endpoints also receive the run's events.

## Run

`e2e/sandbox/stripe.sh` does everything: builds the image, gets a webhook secret from the
Stripe CLI (Docker image, no login), starts the compose stack (`br-e2e-stripe`) and the
webhook forwarder, runs `stripe.spec.ts` (Playwright project `stripe`), prints logs on failure
and removes it all. On failure the HTML report (`playwright-report/`) has each test's trace.

```sh
pnpm exec playwright install chromium   # once
STRIPE_API_KEY=rk_test_… e2e/sandbox/stripe.sh
# SKIP_BUILD=1 reuses the image; KEEP=1 leaves the stack running; extra arguments go to
# `playwright test` (e.g. --grep refund).
```

The key needs the permissions in `docs/guides/stripe-setup.md` (an `sk_test_…` key also works).

## CI

`.github/workflows/e2e-stripe.yml` runs it on demand (Actions → Stripe end-to-end → Run
workflow), weekly on schedule (Monday 04:00 UTC), and on pushes to `main` that touch the money
path. It reads the key from the `STRIPE_TEST_API_KEY` secret and fails when the secret is
missing.
