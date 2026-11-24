# Connecting to a network (optional)

A betterrewards network is a public directory of affiliate programs. Connecting lets partners
find your programs and apply there. The connection is off by default and the instance works
the same without it. Money never flows through a network: commissions and payouts stay on
your instance.

## What is shared

| Data | Sent? |
|---|---|
| Programs you tick under **Admin → Network**: name, commission rate, duration, hold days, customer discount, landing page URL | Yes |
| Decisions on applications that came from the network (approved / rejected) | Yes |
| Daily counts: clicks, new referred customers, active partners, commission totals per currency | Yes |
| For partners who joined through the network and agreed to link their profile: lifetime counts of referred customers, active customers, approved and voided commissions (no amounts) | Yes |
| Customer names, emails, Stripe ids, per-customer revenue | Never |
| Partner payout details, partners who did not come from the network | Never |

What you receive: applications with the partner's network display name, channels and note.
Their email arrives only after you approve **and** the partner agrees on the network to share
it with you.

## Setup

1. Create a key on the server and put it in `.env`:

   ```sh
   docker compose run --rm worker node worker/index.mjs create-network-key
   # NETWORK_PRIVATE_KEY=<printed value>
   ```

   The private key stays in the environment; the database stores only its public half.
2. Restart the app and the worker (`docker compose up -d`).
3. On the network, create a company, verify your domain and create a registration code.
4. In **Admin → Network**, paste the code and connect. (The Network menu item appears once a
   key is set or a connection exists; before that, open it from Settings → More.) Tick the programs to list. They appear
   in the directory once the network approved your company and your landing page's domain is
   verified.

The worker syncs every two minutes (`NETWORK_SYNC_CRON`): it publishes changed listings,
pulls new applications and sends your decisions. A daily report goes out after midnight UTC
(`NETWORK_REPORT_CRON`). A program that is archived or past its end date leaves the directory
at the next sync.

## Partners from the network

A partner can join several of your programs. Each approved program becomes its own
membership (own codes, terms and payouts) under the same email; the portal has a program
switcher. Applications show the partner's network reputation (level and counts reported by
other companies) next to their channels.


1. A partner applies on the network. The application shows up under **Admin → Network**.
2. You approve or reject it. The network tells the partner.
3. An approved partner clicks **Share details** on the network. Their browser comes to
   `/api/network/link` on your instance, goes to the network's consent page, and returns to
   `/api/network/consent` with a signed assertion. The instance checks the network's
   signature (key from `/.well-known/betterrewards-network.json`), the state cookie, the
   expiry and the instance id, then creates the partner (approved) with the shared email.
4. The partner signs in with that email and gets their referral link like any other partner.

## Rotating the key

1. `create-network-key` for a new key.
2. Put the current value of `NETWORK_PRIVATE_KEY` into `NETWORK_PREVIOUS_PRIVATE_KEY` and the
   new key into `NETWORK_PRIVATE_KEY`; restart the app and the worker. Syncing keeps working
   with the previous key.
3. Admin → Network → **Rotate key** (owner). The network now only accepts the new key.
4. Remove `NETWORK_PREVIOUS_PRIVATE_KEY`.

## Disconnecting

**Admin → Network → Disconnect** removes your listings from the directory. Partners you
already have keep working.
