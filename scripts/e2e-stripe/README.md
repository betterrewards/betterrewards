# Stripe end-to-end run

The money path against a real Stripe **test-mode** account, through the compose stack and the
UI: the owner creates a program with a 10% customer discount (Stripe coupon) and adds a
partner (Stripe promotion code, welcome email); the partner enters a payout method; a click is
recorded and its id written onto a Stripe customer, as the SDK does; an invoice payment is
attributed to the click and a subscription to the promotion code; the scheduled job approves
both commissions; a refund after approval leaves them unchanged; the owner creates a payout
batch, the CSV carries the payout method, marking it paid settles the commissions and emails
the partner.

Every Stripe object it creates is named `br-e2e-<run>` and removed or deactivated at the end
(invoices, charges and refunds cannot be deleted in Stripe and stay in test data). The Stripe
account's other webhook endpoints also receive the run's events.

## Setup

1. A test key (`rk_test_…` with the permissions in `docs/guides/stripe-setup.md`, or
   `sk_test_…`) in `STRIPE_API_KEY`.
2. The webhook secret from the Stripe CLI (Docker image, no login needed):

   ```sh
   docker run --rm -e STRIPE_API_KEY stripe/stripe-cli listen --print-secret
   ```

3. Start the stack with `STRIPE_API_KEY`, that `STRIPE_WEBHOOK_SECRET`, `APPROVE_CRON=* * * * *`,
   `APP_URL=http://localhost:3200`, `APP_PORT=3200`, `MAILPIT_UI_PORT=8225`, `SMTP_HOST=mailpit`,
   `SMTP_PORT=1025` (`docker compose -p br-e2e --profile dev-mail up -d`), then
   `docker compose -p br-e2e exec app node worker/index.mjs create-owner owner@acme.example.com`.
4. Forward webhooks to the app:

   ```sh
   docker run -d --name br-e2e-stripe-listen -e STRIPE_API_KEY stripe/stripe-cli listen \
     --forward-to http://host.docker.internal:3200/api/stripe/webhook \
     --events checkout.session.completed,checkout.session.async_payment_succeeded,invoice.paid,charge.refunded,charge.dispute.created,customer.subscription.updated,customer.subscription.deleted
   ```

## Run

```sh
STRIPE_API_KEY=… PLAYWRIGHT_DIR=<dir with node_modules/playwright-core> CHROMIUM=<chromium binary> \
  node scripts/e2e-stripe/run.mjs
```
