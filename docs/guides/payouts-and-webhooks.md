# Payouts and outbound webhooks

better-rewards never holds or sends money. It tells you whom to pay, and you (or your own
system) pay.

## Lifecycle of a commission

```
payment ─▶ pending ──(hold period ends)──▶ approved ──(payout confirmed)──▶ paid
              │ refund / chargeback            │ manual void (owner)
              ▼                                ▼
       reversal entry or void                void
```

- **Pending**: within the program's hold period (default 30 days). Refunds and chargebacks
  append a reversal entry, or void the commission when fully refunded.
- **Approved**: the hold period has passed. Later refunds do not change it.
- **Paid**: included in a payout that was confirmed.

## Payout batches

Admin → Payouts → **Create payout batch** (or set `PAYOUT_BATCH_CRON`, for example
`0 9 1 * *` for 09:00 UTC on the 1st). A batch has one payout per partner and currency:

- includes every approved commission not already in a payout, with reversals netted;
- skips balances below the currency's minimum (Settings, for example `usd=5000`); they carry over;
- never converts currencies.

Then choose how payouts are confirmed.

### Manual (default)

1. **Download CSV**: `payout_id, partner_id, partner_external_id, partner_name, partner_email,
   currency, amount, amount_minor`. Cells that a spreadsheet would run as formulas are prefixed
   with `'`.
2. Pay each partner in your bank, PayPal, Wise or anything else.
3. **Mark paid** with your transfer reference. The payout's commissions become paid.
   **Mark failed** releases them for the next batch.

### Webhook (`payout.confirmed`)

For an automated flow, such as crediting the partner's account in your SaaS or calling your
payment provider. Add an endpoint under Admin → Webhooks (owner only), then create batches with
the **Webhook** method (or `PAYOUT_ADAPTER=webhook`).

Each payout is sent as:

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
    "amount": 1500
  }
}
```

`amount` is in minor units (1500 = 15.00 USD). `partner_external_id` is the id you set on the
partner, so you can match them in your own system.

- Respond **2xx** once you have taken responsibility for paying. The payout is then marked paid.
- Any other response or a timeout (10 s) is retried with backoff: 30 s, doubling, up to 6 h
  between attempts, 24 attempts (about 3.5 days). After that the payout is marked failed and its
  commissions return to the payable pool.
- Deliveries can repeat. Deduplicate on `Idempotency-Key` (or `payout_id`).

### Verifying the signature

The signing secret is shown under Admin → Webhooks → **Show signing secret**. It is derived from
`AUTH_SECRET`, so rotating `AUTH_SECRET` rotates it. Verify like this:

```ts
import { verifyWebhookSignature } from "@better-rewards/core";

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

`PayoutAdapter` in `packages/core` is the extension point for Stripe Connect, PayPal or Wise.
None is built in, so funds never pass through better-rewards.
