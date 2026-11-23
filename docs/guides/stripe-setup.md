# Stripe setup

betterrewards reads payments from **your own** Stripe account with a restricted API key and
receives events through a webhook endpoint you create. There is no Stripe Connect and no OAuth.

You need two values in `.env`:

| Variable | Value |
|---|---|
| `STRIPE_API_KEY` | a restricted key (`rk_live_…` or `rk_test_…`) with the permissions below |
| `STRIPE_WEBHOOK_SECRET` | the signing secret (`whsec_…`) of the endpoint below |

Start in test mode (`rk_test_…`), check everything works, then repeat in live mode.

## 1. Create the restricted key

Stripe Dashboard → Developers → API keys → **Create restricted key**. Set everything to
**None** except:

| Resource | Permission | Used for |
|---|---|---|
| Checkout Sessions | Read | line items of one-time payments; attribution of new subscriptions |
| Invoices | Read | subscription line items; the PaymentIntent behind an invoice (invoice payments) |
| Charges | Read | disputed charge amounts |
| Customers | Read | `metadata.br_click_id` written by the SDK at signup |
| Subscriptions | Read | permission check only (status comes from webhooks) |
| Disputes | Read | permission check only |
| Products | Read | importing your catalog |
| Prices | Read | importing your catalog |
| Webhook Endpoints | Read | *optional*: lets the setup page verify your endpoint and its events |
| Coupons | **Write** | *optional*: the program discount coupon |
| Promotion codes | **Write** | *optional*: one promotion code per approved partner |

Coupons and Promotion codes need **Write** only if your programs offer a customer discount.
The instance then creates one Stripe coupon per program and one promotion code per approved
partner (for example `ADAEXAMPLE`), and deactivates the code when a partner is suspended or the
program ends. If a program is limited to some products, its coupon applies only to those
products. Stripe coupons are immutable, so a program's products are locked once it has a coupon.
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

- **URL:** `<APP_URL>/api/stripe/webhook`, for example `https://rewards.example.com/api/stripe/webhook`.
  The exact URL is shown on the Stripe page in the admin UI.
- **Events:**
  - `checkout.session.completed`
  - `checkout.session.async_payment_succeeded`
  - `invoice.paid`
  - `charge.refunded`
  - `charge.dispute.created`
  - `customer.subscription.updated`
  - `customer.subscription.deleted`

Copy the endpoint's signing secret into `STRIPE_WEBHOOK_SECRET` and restart the containers.

Signatures are verified on the raw request body. Each event is stored once (the Stripe event
id is the primary key) and processed by the worker, so Stripe's retries and redeliveries are
harmless. After processing, the stored payload is cleared.

## 3. Import your products (optional)

Admin UI → Stripe → **Import products**. Programs can then pay only on selected Stripe
products (for example only the Pro plan). Without a selection, every product earns commission.

## 4. Pass the click id to Stripe

Attribution needs the click id on the Checkout Session or the customer. See
[tracking-and-domains.md](tracking-and-domains.md#pass-the-click-id-to-stripe).

## Local testing with the Stripe CLI

```sh
stripe listen --forward-to localhost:3000/api/stripe/webhook   # prints a whsec_… for .env
stripe trigger checkout.session.completed
```

Events show up under Admin → Stripe → Event log, with what processing decided (attributed,
earned, skipped and why).

## What is commissioned

- One-time Checkout payments: the session's line items.
- Subscriptions: every paid invoice (first and renewals), subject to the program's duration
  (first payment, N months or lifetime).
- Commissionable revenue is the line total after discounts, minus inclusive tax, for eligible
  products. Exclusive tax is never part of it.
- Each PaymentIntent earns at most once, even if both a Checkout Session and an invoice
  reference it.
- Refunds and chargebacks reduce a commission only while it is pending (its hold period). After
  approval they are logged and do not change the commission.
