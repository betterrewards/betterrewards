# Payouts and outbound webhooks

betterrewards never holds money. It tells you whom to pay, and you pay from your own accounts:
by hand (CSV and PayPal upload file), or in one click through the PayPal Payouts API or the Wise
API connected to your own PayPal and Wise Business accounts.

## Lifecycle of a commission

```
payment ─▶ pending ──(hold period ends)──▶ approved ──(payout paid)──▶ paid
              │ refund / chargeback            │ manual void (admin)
              ▼                                ▼
       reversal entry or void                void
```

- **Pending**: within the program's hold period (default 30 days). Refunds and chargebacks
  append a reversal entry, or void the commission when fully refunded.
- **Approved**: the hold period has passed. Later refunds do not change it.
- **Paid**: included in a payout that you marked paid, or that PayPal or Wise confirmed.

## Payout batches

**Payouts** previews the next batch: who is ready, how they want to be paid, and who is held
back. **Create payout batch** builds it. To do this on a schedule, pick a **Payout day** under
**Payout rules** there: partners see the next date, and that day the worker prepares the batch and emails you
(`PAYOUT_SCHEDULE_CRON` controls when it checks). `PAYOUT_BATCH_CRON` remains for a custom cron.
A batch has one payout per partner membership (a person in several programs gets one per program)
and currency:

- includes every approved commission not already in a payout, with reversals netted;
- skips balances below the currency's minimum (**Payout rules**, for example USD 50); they carry over;
- skips partners with no way to be paid (no payout method and no external id). Their balance waits,
  and they are emailed to add a method;
- never converts currencies.

### Paying by hand

Always available, whatever else you connect:

1. **Download CSV**: `payout_id, partner_id, partner_external_id, partner_name, partner_email,
   currency, amount, amount_minor, program, payout_method, payout_details, legal_name, tax_id`.
   Partners enter
   their payout method (PayPal, Wise, bank transfer, Alipay or other) once in the portal; it is
   stored
   encrypted with a key derived from `AUTH_SECRET` (keep the old one as `PREVIOUS_AUTH_SECRET` when
   you change it, or partners enter it again). The partner page shows bank account numbers masked;
   the CSV has them in full, and each download is in the audit log. Partners are emailed when their
   payout method changes. Cells that a spreadsheet would run as formulas are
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

### Paying through PayPal or Wise

Connect a channel under **Payouts → Payout channels**.
Only the owner can edit credentials and send API payouts; owners and admins can prepare batches,
download files, record manual results and sync. Credentials are stored encrypted (AES-256-GCM);
environment variables take precedence when set.

| Channel | Partners can choose | Setup |
|---|---|---|
| PayPal Payouts API | PayPal (email or 13-character Payer ID) | Client ID and Secret of a PayPal Business app, Sandbox or Live, **Test connection**. Optional Webhook ID with `https://<APP_URL>/api/webhooks/payouts/paypal` registered in the PayPal Developer Dashboard |
| Wise API | Local bank transfer (USD ACH, EUR IBAN, GBP, AUD, CAD, CNY business SWIFT, other SWIFT; no Wise account needed), Wise email, Alipay (CNY) | API token, Sandbox or Live, business profile id (**Test connection** lists them), and, where Wise accepts API payments (see below), an RSA SCA key pair generated in betterrewards whose public key you upload to Wise. Optional `https://<APP_URL>/api/webhooks/payouts/wise` for `transfers#state-change` |

Wise [accepts API payments](https://docs.wise.com/guides/product/send-money/use-cases/payouts-smbs)
only from business accounts in the US, Canada, Australia, New Zealand, Singapore and Malaysia. With
an account anywhere else, **Pay via Wise** still creates every transfer, and the payouts stay
**Submitted** with a note. Log in to Wise and pay the transfers there; the payouts then become
**Paid** as in step 4. You do not need an SCA key for this.

Partners only see the methods the enabled channels can pay. With no channel enabled, every
method is offered and you pay by hand.

1. Create the batch as usual (or let the payout day prepare it).
2. The owner clicks **Pay via PayPal** or **Pay via Wise**. A confirmation shows Sandbox or Live,
   the number of payouts and the total per currency. It lists partners whose payout method is new
   since they were last paid (the page marks them too): check with them in another way than email,
   then confirm. A method that changes after you looked is asked about again. If you signed in a
   while ago, a code is asked for first ([Security](../../SECURITY.md#authentication-and-authorization)).
3. Each payout is locked and moves to **Submitted** with a deterministic idempotency key, so a
   double click or a retry never pays twice. Network errors keep it Submitted for reconciliation.
4. When PayPal or Wise confirms, through the webhook or the payout sync (`PAYOUT_SYNC_CRON`, every 6 hours
   by default, or **Sync**), the payout becomes **Paid**: commissions are marked paid, the partner
   is emailed with a statement and `payout.confirmed` is sent to your endpoints.
5. A failed or returned transfer becomes **Failed**: its commissions go back to the partner's
   payable balance for the next batch and the partner is told why.

Environment overrides: `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`,
`PAYPAL_MODE`, `WISE_API_TOKEN`, `WISE_PROFILE_ID`, `WISE_SCA_PRIVATE_KEY`,
`WISE_SOURCE_CURRENCY`, `WISE_MODE` (see `.env.example`). PayPal Live payouts need Payouts access
approved on your PayPal Business account; Wise Live transfers paid through the API need a funded
balance.

## `payout.confirmed` webhook

Optional. Use it to update your own system when you have paid a partner, for example to show
"paid" in your SaaS or to keep your books in sync. Add an endpoint under **Settings → Notifications &
webhooks** (owner only). Each payout that becomes paid, by hand or through PayPal or Wise, is sent
once:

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
partner, so you can match them in your own system. `partner_external_id` and `reference` can be
`null`.

- Respond **2xx** to acknowledge. The notification does not change the payout: it is already
  paid when the event is sent.
- Any other response or a timeout (10 s) is retried with backoff: 30 s, doubling, up to 6 h
  between attempts, 24 attempts (about 3.5 days). Settings → Notifications & webhooks shows each
  delivery.
- Deliveries can repeat. Deduplicate on `Idempotency-Key` (or `payout_id`).

### Verifying the signature

The signing secret is shown under Settings → Notifications & webhooks → **Show signing secret**. It
is derived from `AUTH_SECRET`, so rotating `AUTH_SECRET` rotates it. Compute
`HMAC-SHA256(secret, "<t>.<raw body>")` in hex over the exact bytes received, compare it to `v1`
in constant time, and reject timestamps more than 5 minutes from now:

```ts
export async function verifyBetterRewards(rawBody: string, header: string, secret: string) {
  const parts = Object.fromEntries(header.split(",").map((part) => part.split("=", 2)));
  const timestamp = Number(parts.t);
  if (!parts.v1 || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${rawBody}`));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (expected.length !== parts.v1.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ parts.v1.charCodeAt(i);
  return diff === 0;
}
```

Inside this monorepo, `verifyWebhookSignature` in `@betterrewards/core` does the same.

## All outbound events

Every event uses the same envelope (`id`, `type`, `created` as Unix seconds, `data`) and the same
signed delivery and retries. Amounts are minor units. Times are Unix seconds. Events carry ids and
amounts only — never names or emails.

| Event | `data` | Sent when |
|---|---|---|
| `commission.created` | `entry_id`, `partner_id`, `partner_external_id`, `program_id`, `customer_id` (the provider's customer key), `first_sale`, `revenue {amount, currency}`, `commission {amount, currency}`, `available_at`, `test` | The billing ledger records a commission, in the same transaction — a rolled-back sale sends nothing, and a payment delivered twice earns (and sends) once. `revenue.currency` is what the customer paid in; `commission.currency` is the commission's own currency, which differs for a flat rate. `test` is true when the payment was made in the provider's test or sandbox mode |
| `commission.reversed` | `entry_id` (the original earning), `partner_id`, `program_id`, `commission {amount, currency}` (the negative share this event took back), `reason` (`refund` or `dispute`), `full` | A refund or dispute reverses or voids a pending commission |
| `partner.applied` | `partner_id`, `program_id` | A new application, or a re-application after leaving or rejection, is saved as pending |
| `partner.flagged` | `flag_id`, `partner_id`, `program_id`, `kind` | The risk check found a new hint for a partner, or a cleared hint appeared again. Ids and kind only — the evidence is on the risk page, never in the event. A sweep that finds more than five sends chat destinations one summary message instead |
| `payout.confirmed` | the payout (above) | A payout was marked paid |
| `instance.updated` | `{}` | Settings, branding or a provider connection changed, or a tracking check passed for the first time |
| `program.updated` | `{ program_id }` | A program was created, edited, archived or ended |
| `partner.updated` | `{ partner_id, program_id }` | A membership changed |

**These events are reminders, not an accounting feed.** Reconcile against the commission ledger,
not the notifications: when a dispute is won (or a refund fails) the commission is restored and no
event is sent. Finished deliveries are deleted after 90 days; pending ones are kept until they
succeed or fail for good. Deduplicate on `Idempotency-Key` (the event `id`).

Which events a destination receives is chosen when it is added. An empty selection means every
event (for chat destinations: every chat event, including ones added later).

## Slack and Discord destinations

Add one under **Settings → Notifications & webhooks**, choose **Slack channel** or **Discord
channel**, and paste the channel's incoming webhook URL:

- Slack: create an incoming webhook for the channel in your Slack app; its URL is
  `https://hooks.slack.com/services/…`.
- Discord: in the channel's **Integrations → Webhooks**, create a webhook; its URL is
  `https://discord.com/api/webhooks/…` (the `discordapp.com` and `ptb.`/`canary.` hosts work too).

The URL is a credential — anyone who has it can post to the channel — so it is stored encrypted
(`AUTH_SECRET`; keep `PREVIOUS_AUTH_SECRET` set during a rotation, or reconnect the destination)
and shown only masked. It never appears in the Admin API, the audit log or delivery errors.

Chat destinations receive only `commission.created`, `commission.reversed`, `partner.applied`,
`partner.flagged` and `payout.confirmed`, rendered with the partner's and program's names looked up when the message is
sent (a deleted partner reads as "a partner"), in the owner's language, with amounts formatted and
a link to the matching admin page. Names are escaped, so a partner named `@everyone` or `<@U123>`
cannot ping anyone. **Send test** posts a sample sale message. There is no signing header: the
secret URL *is* the credential, and a 2xx from Slack/Discord marks the delivery sent. These events
are also not an accounting feed — see above.

## Adding a payout provider

PayPal and Wise are built in (`apps/app/src/server/payout-providers`). Another provider, such as
Stripe Connect, is added in four places:

1. its id in `payoutProviderSchema` (`apps/app/src/lib/provider-ids.ts`) and the `payout_provider_configs`
   provider enum (a migration);
2. its payee methods in `apps/app/src/lib/payout-channels.ts`;
3. a `PayoutProviderClient` (test, submit, sync, verify webhooks) next to `paypal.ts` and
   `wise.ts`, with its settings in `config.ts` (the shared sealed store);
4. an entry in `server/payout-providers/registry.ts`, plus its webhook route and settings panel.

Money always moves from the owner's own account, never through betterrewards.

## Notification emails

The worker sends these (queued, retried; skipped with a warning when no email transport such as
SMTP, Resend or Cloudflare Email Service is configured):

| To | When |
|---|---|
| Owner and admins | someone applies on a join page or through the Admin API; the scheduled payout batch is ready |
| Partner | approved, not approved, or invited to a program; first commission from a new customer; commissions passed the hold period; a payout method is needed |
| Partner | a payout is paid or failed; the program ended |
| Partner | 3 and 10 days after the welcome email, while their link brings no visitors (see below) |

### Partners who have not started

Most partners who never earn anything never place their link. So a new partner whose link has
fewer than 3 visits (their own tries look the same as anyone's) gets at most two more emails:

1. **After 3 days, how to start.** Put the link where they already mention your product, what one
   customer earns them, where the link goes on the channels they told you about, and text to use.
   All of it is read from your settings: the product name and tagline (**Product page**), web
   prices, commission and discount, payout day and minimum, and your **Materials**. A text material
   with `{link}` or `{code}` (up to 600 characters) is used before the tagline. What you have not
   filled in is left out.
2. **After 10 days, what is missing.** They answer with a number, and the reply goes to your contact
   email. Without a contact email this one is not sent.

They stop with the third visit, or a first entered code or customer, and when the partner leaves, is suspended,
or clicks "Stop them". Bot clicks do not count as visits. Nothing is sent while the instance cannot
know about visits: the install check or the short-link domain has to be verified, or a visit
recorded. Partners who never got a welcome email, such as those imported without one, get none of
these either.

The switch is under **Partners → Application rules**. They go out with the `PROGRAM_SWEEP_CRON` job,
every 6 hours.
