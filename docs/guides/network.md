# Connecting to a network (optional)

A betterrewards network is a public directory of affiliate programs. Connecting lets partners
find your programs and apply there. One instance connects to one network product; a company can
own several products, each with its own instance. The connection is off by default and the
instance works the same without it. Money never flows through a network: commissions and payouts
stay on your instance.

## What is shared

| Data | Sent? |
|---|---|
| Product name, website, logo and about text from **Settings** | Yes |
| Programs you tick under **Network**: name, commission rate, duration, hold days, customer discount, landing page URL | Yes |
| Instance capability flags: connected billing providers (provider, sandbox/live mode, platforms), tracking verification flags, supported payout methods & schedule day, and auto-approve setting | Yes |
| Decisions on applications that came from the network (approved / rejected) | Yes |
| Daily counts: clicks, new referred customers, active partners, commission totals per currency | Yes |
| For partners who joined through the network and agreed to link their profile: lifetime counts of referred customers, active customers, approved and voided commissions (no amounts) | Yes |
| Salted email hashes of existing partners (for automatic account claiming on the network; no plaintext emails) | Only if enabled under **Network** |
| Customer names, emails, Stripe ids, per-customer revenue | Never |
| Partner payout details, plaintext emails of unlinked partners | Never |

What you receive: applications with the partner's network display name, channels and note.
Their email arrives only after you approve **and** the partner agrees on the network to share
it with you.

## Setup

Connect in one click (recommended):

1. On the last step of the setup wizard, or under **Network**, click **Connect to
   betterrewards.network** (the wizard calls it **Connect with OAuth**).
2. Sign in on the network (or create your account), choose or create a company and product, and click
   **Authorize**. Product details from this instance's Settings (name, website URL, logo URL) are
   passed along and synced automatically. You come back to your instance, connected. The instance
   creates its own Ed25519 key, keeps the private half encrypted with `AUTH_SECRET`, and registers
   the public half with the network.
3. Publish the product on the network and tick the programs to list. A listed program appears in the
   public directory once all visibility checks pass: the company is approved, the instance is active,
   the landing page's domain is verified (via a DNS TXT record on `_betterrewards-network.<domain>`
   or `/.well-known/betterrewards-network.txt` as shown in the network console), and neither the
   product nor listing is hidden by an operator. New products under an already approved company do
   not need another review.

Prefer to manage the key yourself, or connect without a browser on the network? Connect with a
registration code instead:

1. Create a key and put it in the environment of the app and the worker:

   ```sh
   docker compose run --rm worker node worker/index.mjs create-network-key
   # NETWORK_PRIVATE_KEY=<printed value>
   ```

2. On the network, create a company if needed, choose the product, verify your domain and create
   a registration code for it.
3. Under **Network**, choose **Or connect with a registration code**, paste it
   and connect.

   Or set it as `NETWORK_REGISTRATION_CODE` next to `NETWORK_PRIVATE_KEY`: an instance that has
   never been connected registers itself with it after its first request (or when the worker
   starts), with nobody pasting anything. Once registered, or after an owner disconnects, the
   variable is ignored; remove it whenever you like. Hosted instances on betterrewards.network are
   connected this way when they are created.

The Network page shows the current product name from Settings, the bound product and company
identity, and a link to the network console.

Outbound changes (product details, listings, decisions) push immediately on save; the worker also
syncs every 6 hours (`NETWORK_SYNC_CRON`, default `0 */6 * * *`) to pull new applications, and sends a daily
report at midnight UTC (`NETWORK_REPORT_CRON`, default `0 0 * * *`). A program that is archived or
past its end date leaves the directory at the next sync.

## Partners from the network

A partner can join several of your programs. Each approved program becomes its own
membership (own codes, terms and payouts) under the same email; the portal has a program
switcher. Applications show the partner's network reputation (level and counts reported by
other companies) next to their channels.


1. A partner applies on the network. The application shows up under **Network**.
2. You approve or reject it. The network tells the partner.
3. An approved partner clicks **Share details** on the network. Their browser comes to
   `/api/network/link` on your instance, goes to the network's consent page, and returns to
   `/api/network/consent` with a signed assertion. The instance checks the network's
   signature (key from `/.well-known/betterrewards-network.json`), the state cookie, the
   expiry and the instance id, then creates the partner (approved) with the shared email.
4. The partner signs in with that email and gets their referral link like any other partner.

## Real-time partner summaries

For a linked network profile, the network can request
`GET /api/network/v1/partners/:profileId/summary`. The signed response contains one entry per
membership, with the existing `nextPayoutOn` schedule date plus these live fields:

- `stats`: non-bot, non-coupon-code tracked clicks and referred customers for the trailing 30 days
  (`clicks30d`, `customers30d`) and all time (`clicksTotal`, `customersTotal`).
- `balances`: ledger totals per currency. Approved, pending and paid retain their ledger meanings.
- `nextPayout`: payout readiness per currency in integer minor units. `payable` is approved
  commission less amounts in pending or submitted payouts (never below zero), `minimum` is the
  configured minimum for that currency, and `ready` is true only when `payable` is above zero and
  reaches the minimum. This does not change `nextPayoutOn`.
- `paidByMonth`: sums of payouts whose status is paid, grouped by UTC `paid_at` month and currency,
  for the current calendar month and the preceding 11 months. `month` uses `YYYY-MM` and `amount`
  is in integer minor units.

The response exposes no customer PII, payout account details, or memberships that are not linked
to the requesting network profile.

## Rotating the key

Connected in one click? Disconnect and connect again: the instance creates a new key. With a key
in the environment:

1. `create-network-key` for a new key.
2. Put the current value of `NETWORK_PRIVATE_KEY` into `NETWORK_PREVIOUS_PRIVATE_KEY` and the
   new key into `NETWORK_PRIVATE_KEY`; restart the app and the worker. Syncing keeps working
   with the previous key.
3. Network → **Rotate key** (owner). The network now only accepts the new key.
4. Remove `NETWORK_PREVIOUS_PRIVATE_KEY`.

## Disconnecting

**Network → Disconnect** removes your listings from the directory and closes
the partners' live balances and sign-in from the network. Partners you already have keep working
on your instance. Connecting again restores the listings with a new key.
