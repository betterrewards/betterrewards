# Payouts and outbound webhooks

betterrewards never holds or sends money. It tells you whom to pay, you pay, and you mark
the payout paid.

## Lifecycle of a commission

```
payment ─▶ pending ──(hold period ends)──▶ approved ──(payout marked paid)──▶ paid
              │ refund / chargeback            │ manual void (admin)
              ▼                                ▼
       reversal entry or void                void
```

- **Pending**: within the program's hold period (default 30 days). Refunds and chargebacks
  append a reversal entry, or void the commission when fully refunded.
- **Approved**: the hold period has passed. Later refunds do not change it.
- **Paid**: included in a payout you marked paid.

## Payout batches

Admin → Payouts previews the next batch: who is ready, how they want to be paid, and who is held
back. **Create payout batch** builds it. To do this on a schedule, pick a **Payout day** in
Settings: partners see the next date, and that day the worker prepares the batch and emails you
(`PAYOUT_SCHEDULE_CRON` controls when it checks). `PAYOUT_BATCH_CRON` remains for a custom cron.
A batch has one payout per partner membership (a person in several programs gets one per program)
and currency:

- includes every approved commission not already in a payout, with reversals netted;
- skips balances below the currency's minimum (Settings, for example `usd=50`); they carry over;
- skips partners with no way to be paid (no payout method and no external id). Their balance waits,
  and they are emailed to add a method;
- never converts currencies.

Paying is always manual:

1. **Download CSV**: `payout_id, partner_id, partner_external_id, partner_name, partner_email,
   currency, amount, amount_minor, program, payout_method, payout_details, legal_name, tax_id`.
   Partners enter
   their payout method (PayPal, Wise, bank transfer or other) once in the portal; it is stored
   encrypted with a key derived from `AUTH_SECRET` (changing the secret means partners enter it
   again) and shown on the partner page. Cells that a spreadsheet would run as formulas are
   prefixed with `'`.
2. Pay each partner in your bank, PayPal, Wise or anything else. For partners who chose PayPal,
   **PayPal file (USD)** (one per currency) downloads PayPal's bulk payout format: no header row,
   then `email, amount, currency, customer id, note, PAYPAL`. Upload it in PayPal under
   Business tools → Payouts to pay them all at once (PayPal takes up to 5,000 rows and one
   currency per file). The customer id is the payout id without its `pay_` prefix, cut to
   PayPal's 30 characters. Partners whose PayPal details contain no email are left out; pay them
   from the CSV. Wise and bank transfers need structured bank details that partners enter as free
   text, so there is no Wise file.
3. **Mark paid** with your transfer reference, per payout or **Mark all paid** for the batch. The
   payout's commissions become paid, a `payout.confirmed` notification is sent to your webhook
   endpoints (below), and the partner gets an email and a printable statement.
   **Mark failed** with a reason releases the commissions for the next batch and tells the partner.

## `payout.confirmed` webhook

Optional. Use it to update your own system when you have paid a partner, for example to show
"paid" in your SaaS or to keep your books in sync. Add an endpoint under Admin → Webhooks
(owner only). Each payout marked paid is sent once:

```http
POST https://your-system.example.com/hooks/rewards
Content-Type: application/json
BetterRewards-Signature: t=1795270000,v1=5f0c…
Idempotency-Key: evt_…

{
  "id": "evt_…",
  "type": "payout.confirmed",
  "created": 1795270000,
  "data": {
    "payout_id": "pay_…",
    "batch_id": "pob_…",
    "partner_id": "ptr_…",
    "partner_external_id": "acct-42",
    "currency": "usd",
    "amount": 1500,
    "reference": "bank-transfer-0001",
    "paid_at": 1795270000
  }
}
```

`amount` is in minor units (1500 = 15.00 USD). `partner_external_id` is the id you set on the
partner, so you can match them in your own system.

- Respond **2xx** to acknowledge. The notification does not change the payout: it is already
  paid when the event is sent.
- Any other response or a timeout (10 s) is retried with backoff: 30 s, doubling, up to 6 h
  between attempts, 24 attempts (about 3.5 days). Admin → Webhooks shows each delivery.
- Deliveries can repeat. Deduplicate on `Idempotency-Key` (or `payout_id`).

### Verifying the signature

The signing secret is shown under Admin → Webhooks → **Show signing secret**. It is derived from
`AUTH_SECRET`, so rotating `AUTH_SECRET` rotates it. Verify like this:

```ts
import { verifyWebhookSignature } from "@betterrewards/core";

const ok = await verifyWebhookSignature({
  secret: process.env.BETTER_REWARDS_WEBHOOK_SECRET!,
  body: rawBody, // the exact bytes received, before JSON parsing
  header: request.headers.get("BetterRewards-Signature") ?? "",
  now: new Date(),
});
```

Or by hand: compute `HMAC-SHA256(secret, "<t>.<raw body>")` in hex and compare it to `v1` in
constant time. Reject timestamps more than 5 minutes from now.

## Adding a payout provider

`PayoutAdapter` in `packages/core` is the extension point for paying through Stripe Connect,
PayPal or Wise. None is built in; paying is manual, so funds never pass through betterrewards.

## Notification emails

The worker sends these (queued, retried; skipped with a warning when the worker has no
`SMTP_HOST`/`EMAIL_FROM`):

| To | When |
|---|---|
| Owner and admins | someone applies on a join page; new applications arrive from the network |
| Partner | their membership in a program is approved (link to that program's portal) |
| Partner | a payout is marked paid |
