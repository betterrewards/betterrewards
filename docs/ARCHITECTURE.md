# Architecture

betterrewards is a single-business, self-hosted service. One instance belongs to one SaaS
business and reads one Stripe account. It is the source of truth for clicks, attributed
customers, the commission ledger and payouts. It never holds or moves money.

```
                 ┌────────────────────── your infrastructure ──────────────────────┐
 visitor ──?via=──▶ your SaaS site ── br.js ──POST /api/track/click──▶  apps/app   │
 visitor ──────────▶ go.your-saas.com/<code> ─────────302 ?betterrewards_referral=──▶ (same app) │
                    your backend ── click id ──▶ Stripe (customer metadata,        │
                                                 Checkout client_reference_id)     │
 Stripe ── webhook ─────────────────────────────────────────────────▶  apps/app    │
                                         record event ─▶ Postgres ◀─ apps/worker   │
                                                          (pg-boss)   jobs         │
 owner ── admin UI ─▶ apps/app ◀── partner portal ── partners                     │
 apps/worker ── signed payout.confirmed (after "mark paid") ──▶ your system (optional) │
                 └──────────────────────────────────────────────────────────────────┘
```

## Processes

One Docker image, three commands:

| Command | Role |
|---|---|
| `node worker/index.mjs migrate` | applies SQL migrations, exits (compose runs it first) |
| `node worker/index.mjs create-owner <email> [--replace]` | sets the instance owner, exits |
| `node app/server/index.mjs` | TanStack Start app (Nitro node server): UI, API, Stripe webhook, tracking, short links |
| `node worker/index.mjs` | pg-boss worker: Stripe event processing, approvals, payout batches, webhook delivery, maintenance |

Postgres is the only dependency. Queues live in the `pgboss` schema.

Vercel and Cloudflare have no `migrate` step to run: the first request after a deploy applies
pending migrations (bundled into the build, serialized with an advisory lock, recorded in the
same `drizzle.__drizzle_migrations` table) and creates the queues (`server/db/setup.ts`).

## Packages

| Package | Rule |
|---|---|
| `packages/core` | Pure business logic: commission rules, durations, the ledger state machine and reversals, attribution, payout batching, CSV, webhook signing, the `AnalyticsStore` and `PayoutAdapter` interfaces. No Node, database or framework imports; a lint rule and its tsconfig enforce this. |
| `apps/app/src/server` | Adapters around core: Drizzle schema and queries, Stripe gateway, services, server functions, routes. Route files only call services. |
| `apps/worker` | Wires pg-boss queues and schedules to the job handlers in `apps/app/src/server/jobs`. |
| `packages/sdk` | Browser snippet and Stripe parameter helpers for the SaaS that embeds betterrewards. |
| `packages/protocol` | Versioned (`/v1`) wire types for an optional network connection: Ed25519-signed requests with timestamp and idempotency key, aggregate-only reports. Used by the optional network connection (`apps/app/src/server/services/network.ts`, see [the guide](guides/network.md)); nothing connects unless `NETWORK_PRIVATE_KEY` is set. |

## Request paths

Thin public endpoints (validate, write, return). All are rate limited per client IP with a
Postgres fixed-window counter (an UNLOGGED table, shared by every replica).

| Path | Host | What happens |
|---|---|---|
| `POST /api/track/click` | `APP_URL` | snippet reports `?via=<code>`; one insert into `clicks`; returns the click id |
| `GET /<code>` | `TRACKING_DOMAIN` | records a click, 302 to the program's landing page with `?via=<code>&betterrewards_referral=<id>` |
| `GET /api/track/promotion-code?click=` | `APP_URL` | partner's active promotion code, to pre-apply at checkout |
| `POST /api/stripe/webhook` | `APP_URL` | verifies the signature over the raw body, inserts `stripe_events` (event id is the primary key), enqueues `stripe-event`, returns 200 |
| `/api/auth/*` | `APP_URL` | better-auth: magic link, Google, session |

Requests for `TRACKING_DOMAIN` are handled by a request middleware before routing. Other
state-changing requests must be same-origin (CSRF middleware).

## Attribution

1. A click gets a server-issued id (`clk_` + 128 random bits). Its timestamp is recorded by the
   instance, so the attribution window is enforced server-side and cannot be relabeled.
2. The snippet stores the id in a first-party cookie. The SaaS backend puts it into Stripe:
   `client_reference_id` and/or `metadata.betterrewards_referral` on the Checkout Session, and
   `metadata.betterrewards_referral` on the customer at signup (`packages/sdk`).
3. The first attributed checkout or payment creates a **referral**: Stripe customer → partner.
   Every later payment of that customer resolves through the referral. Renewals need no cookie.
4. Precedence (core `decideAttribution`): existing referral, then a mapped promotion code,
   then a click inside the partner's attribution window. New referrals need an approved
   partner; suspended partners keep earning on customers they already referred.

## Stripe events

| Event | Effect |
|---|---|
| `checkout.session.completed`, `checkout.session.async_payment_succeeded` | attribution; one-time payments are commissioned from the session's line items |
| `invoice.paid` | commission for subscription payments (first and renewals); attribution fallback via customer metadata, the subscription's Checkout Session and invoice discounts |
| `charge.refunded` | reversal of a **pending** commission (cumulative, so redeliveries are harmless) |
| `charge.dispute.created` | same as a refund, for the disputed amount |
| `customer.subscription.updated` / `.deleted` | subscription status on the referral |

Each payment (PaymentIntent) earns at most once: a partial unique index on
`commission_entries.payment_key`. Processing runs in the worker with pg-boss retries. After
processing, the stored Stripe payload is cleared so customer data is not retained.

## Commission ledger

`commission_entries` is append-only. Amount, partner, currency and links never change; `state`
moves forward only: `pending → approved → paid`, or `pending | approved → void`. A database
trigger enforces this, refuses deletes and truncation, and logs every transition to
`commission_entry_events` (itself append-only).

- Earnings are created pending with `available_at = created_at + hold days` (snapshot).
- A refund or chargeback while pending appends a negative reversal entry with the same
  `available_at`, or voids the earning when fully refunded.
- After approval, refunds are recorded but do not change the ledger (decision Q4).
- The `approve-due` job approves pending entries whose `available_at` has passed.

## Payouts

`createPayoutBatch` groups approved entries that are not already in a live payout, per partner
and currency, nets reversals, and applies per-currency minimums (no FX). Paying is manual:
download the CSV (formula-injection safe), pay outside betterrewards, then mark each payout
paid (its entries become paid) or failed (its entries return to the payable pool). Marking paid
queues a signed `payout.confirmed` notification, keyed by the partner's external id, for the
owner's webhook endpoints.

`PayoutAdapter` in core is the extension point for Stripe Connect, PayPal or Wise.

## Outbound webhooks

Built in, no third-party service. Each delivery is a row in `webhook_deliveries`. Headers:
`BetterRewards-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">` and `Idempotency-Key`.
Retries back off from 30 s, doubling up to 6 h, for 24 attempts (about 3.5 days). Endpoint
secrets are derived from `AUTH_SECRET` and the endpoint id, so no secret is stored in the database.

## Analytics

Clicks live in Postgres behind the `AnalyticsStore` interface (core). The default store writes
the `clicks` table and answers daily clicks and visits (non-bot) and top referrers with SQL.
Analytics never feed attribution. Raw IPs are not stored, only a keyed hash.

## Jobs (apps/worker, or serverless)

Jobs are pg-boss queues in Postgres. In Docker the `worker` process runs them and pg-boss fires
the schedules. On Vercel and Cloudflare there is no long-running process
(`server/jobs/serverless.ts`): a request's queued jobs are worked off right after it responds
(`waitUntil`), and a cron trigger (Cloudflare: every minute; Vercel: a Schedule calling
`/api/cron/tick`, every 15 minutes by default) queues every schedule that fell due since the
previous tick (the same `*_CRON` settings; the last tick is kept in `job_ticks`, so late or
jittered triggers miss nothing) and works the queues (`server/jobs/tick.ts`). Handlers
(`createJobHandlers`) and retries are shared, so any deployment can process jobs another
queued. On Cloudflare per-request state (database pool, auth, the Stripe lookup) lives in a
request scope (`server/runtime.ts`); Docker and Vercel keep process-wide singletons. See
[guides/deploy-vercel.md](guides/deploy-vercel.md) and
[guides/deploy-cloudflare.md](guides/deploy-cloudflare.md).

| Queue | Schedule (UTC, env) | What it does |
|---|---|---|
| `stripe-event` | on demand | process one recorded Stripe event |
| `approve-due` | `APPROVE_CRON` (`*/15 * * * *`) | approve commissions after their hold period |
| `payout-batch` | `PAYOUT_BATCH_CRON` (off) | create a payout batch (paying stays manual) |
| `webhook-delivery` | `WEBHOOK_DELIVERY_CRON` (every minute, and right after "mark paid") | send due outbound webhooks |
| `maintenance` | `MAINTENANCE_CRON` (`*/10 * * * *`) | re-enqueue stalled Stripe events, prune rate-limit counters |
| `program-sweep` | `PROGRAM_SWEEP_CRON` (`*/5 * * * *`) | archive programs past their end date, turn their Stripe promotion codes off, retry failed deactivations |

## Data model (main tables)

`users` (role owner/admin/partner) · `settings` (singleton) · `programs` and
`program_eligible_products` · `stripe_products`, `stripe_prices` (imported catalog) ·
`partners`, `partner_overrides`, `referral_codes`, `promotion_codes` · `clicks` · `referrals` ·
`stripe_events` · `commission_entries`, `commission_entry_events` · `payout_batches`, `payouts`,
`payout_items` · `webhook_endpoints`, `webhook_deliveries` · `audit_events` ·
`request_rate_limits`.

## Key decisions

See [decisions/README.md](decisions/README.md).
