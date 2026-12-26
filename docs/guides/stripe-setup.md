# Stripe setup

betterrewards reads payments from **your own** Stripe account with a restricted API key and
receives events through a webhook endpoint. There is no Stripe Connect and no OAuth.

## Quick path: paste the key in the admin UI

1. In the setup wizard (or **Stripe** in the admin), click **Create restricted key in Stripe**.
   Stripe opens its key form. Set the permissions in [the table below](#1-create-the-restricted-key)
   (the page lists them too), leave everything else at **None**, click **Create key** and copy it.
   The link pre-selects them, but Stripe does not document that behaviour, so check each row.
2. Paste it and click **Connect**.

betterrewards checks the key, stores it encrypted in the database (AES-256-GCM, with a key
derived from `AUTH_SECRET`) and creates its webhook endpoint in your Stripe account, keeping
the signing secret. It takes effect at once: no restart, no redeploy.

The endpoint is created automatically only when Stripe can reach the instance (`APP_URL` is a
public `https://` address) and the key has **Webhook Endpoints: Write**. Otherwise the page asks
you to add the endpoint yourself ([step 2](#2-create-the-webhook-endpoint)) and paste its
signing secret. betterrewards only ever replaces endpoints it created itself (marked with
`created_by: betterrewards` metadata); if another endpoint already uses the URL, you paste that
one's secret instead.

If `AUTH_SECRET` changes, saved credentials can no longer be decrypted and the page asks for
the key again.

## Alternative: environment variables

| Variable | Value |
|---|---|
| `STRIPE_API_KEY` | a restricted key (`rk_live_…` or `rk_test_…`) with the permissions below |
| `STRIPE_WEBHOOK_SECRET` | the signing secret (`whsec_…`) of the endpoint below |

When set, these take precedence over what is saved in the admin UI, and the UI shows them as
managed by the environment. They take effect after a restart or redeploy.

Start in test mode (`rk_test_…`), check everything works, then repeat in live mode. Commissions of
test payments are real entries in the ledger, marked **Test**: void the ones left over before your
first payout.

## 1. Create the restricted key

Stripe Dashboard → Developers → API keys → **Create restricted key**. Set everything to
**None** except:

| Resource | Permission | Used for |
|---|---|---|
| Checkout Sessions | Read | line items of one-time payments; attribution of new subscriptions |
| Invoices | Read | subscription line items; the PaymentIntent behind an invoice (invoice payments) |
| Charges | Read | disputed charge amounts |
| Customers | Read | `metadata.betterrewards_referral` written by the SDK at signup |
| Subscriptions | Read | permission check only (status comes from webhooks) |
| Disputes | Read | permission check only |
| Products | Read | importing your catalog |
| Prices | Read | importing your catalog |
| Webhook Endpoints, Event Destinations | **Write** | *optional*: lets the setup page create and verify its own endpoint (Read is enough to verify only) |
| Coupons | **Write** | *optional*: the program discount coupon |
| Promotion codes | **Write** | *optional*: one promotion code per approved partner |

Coupons and Promotion codes need **Write** only if your programs offer a customer discount.
The instance then creates one Stripe coupon per program and one promotion code per approved
partner (for example `ADAEXAMPLE`), and deactivates the code when a partner is suspended or the
program ends. The coupon gives the program's percentage for the first payment (`once`) or the
first N months (`repeating`, N at most 12): Stripe discounts every invoice dated within those
months, so a monthly price gets N discounted months and a yearly price its first year. If a
program is limited to some products, its coupon applies only to those products. Stripe coupons
are immutable, so a program's discount and products are locked once it has a coupon. The App
Store and Google Play get the same discount: see
[Products and store offers](products-and-store-offers.md).
If the key cannot turn a code off or back on, **Programs** shows a warning and the worker keeps
retrying. You can also change the code by hand in Stripe, and the warning clears at the next
sweep.
Without Write, attribution uses links, and you can still map promotion codes you created
yourself (Read is enough for that).

The admin UI's **Stripe** page runs a permission check. It only makes read calls, because
creating objects just to test a write permission would leave real coupons in your account. A
missing write grant shows up the first time a coupon or code is created.

## 2. Create the webhook endpoint

Stripe Dashboard → Developers → Webhooks → **Add endpoint**:

- **URL:** `<APP_URL>/api/webhooks/billing/stripe`, for example `https://rewards.example.com/api/webhooks/billing/stripe`.
  The exact URL is shown on the Stripe page in the admin UI.
- **Events:**
  - `checkout.session.completed`
  - `checkout.session.async_payment_succeeded`
  - `invoice.paid`
  - `payment_intent.succeeded`
  - `charge.refunded`
  - `charge.refund.updated`
  - `charge.dispute.created`
  - `charge.dispute.closed`
  - `customer.subscription.updated`
  - `customer.subscription.deleted`

Paste the endpoint's signing secret on the Stripe page of the admin UI, or put it in
`STRIPE_WEBHOOK_SECRET` and restart the containers.

Signatures are verified on the raw request body. Each event is stored once (the Stripe event
id is the primary key) and processed by the worker, so Stripe's retries and redeliveries are
harmless. After processing, the stored payload is cleared.

## 3. Import your products (optional)

Admin UI → Stripe → **Import products**. Programs can then pay only on selected Stripe
products (for example only the Pro plan). Without a selection, every product earns commission.

## 4. Pass the click id to Stripe

Attribution needs the click id on the Checkout Session or the customer. See
[tracking-and-domains.md](tracking-and-domains.md#pass-the-click-id-to-stripe).

## Stripe Managed Payments

[Managed Payments](https://docs.stripe.com/payments/managed-payments) makes Stripe the merchant of
record for Checkout and Payment Links. Setup is the same: same key, same events, same metadata.
Checked in test mode in December 2026 with one-time payments, subscriptions, a renewal, refunds, a
Payment Link, a promotion code and a dispute.

- Stripe also creates an invoice for a one-time payment, so `invoice.paid` arrives next to
  `checkout.session.completed`. The payment earns once.
- Customers can pay in their own currency. Commissions are in the currency of the price.
- Stripe may refund a customer without asking you, up to 60 days after the payment. A hold period
  of 60 days covers that.
- If the customer paid in another currency, Stripe reports a dispute a few percent below the
  payment (our $59.50 test payment was disputed for $57.21), because it leaves out the conversion
  fee. A dispute of at least 90% of such a payment reverses the whole commission.

## Local testing with the Stripe CLI

```sh
stripe listen --forward-to localhost:3000/api/webhooks/billing/stripe   # prints a whsec_… for .env
stripe trigger checkout.session.completed
```

Events show up under Integrations → Stripe → Event log, with what processing decided (attributed,
earned, skipped and why).

## What is commissioned

- One-time Checkout payments: the session's line items.
- Subscriptions: every paid invoice (first and renewals), subject to the program's duration
  (first payment, N months or lifetime).
- Commissionable revenue is the line total after discounts, minus inclusive tax, for eligible
  products. Exclusive tax is never part of it. Credit lines count against the charge: an
  upgrade mid-period earns on what its proration invoice charges.
- Each PaymentIntent earns at most once, even if both a Checkout Session and an invoice
  reference it.
- Refunds and chargebacks reduce a commission only while it is pending (its hold period). After
  approval they are logged and do not change the commission.
- A refund that later fails or is cancelled (`charge.refund.updated`) voids its reversal—pending or
  approved, though not once paid—and restores the commission.
- A chargeback reverses the commission it disputes. If you win the dispute (or an inquiry closes
  without a chargeback), the reversal is voided and the commission is back, also when the hold
  has ended meanwhile; refunds of the charge still count.
