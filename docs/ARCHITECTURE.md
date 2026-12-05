# Architecture

betterrewards is a single-business, self-hosted referral service. One instance belongs to one SaaS
business and can run multiple programs. It is the source of truth for clicks, attributed customers,
the commission ledger and payouts. It accepts billing events from Stripe, Apple App Store, Google
Play and RevenueCat, and can pay partners manually, through PayPal Payouts or through Wise. It does
not hold funds itself.

```
 visitor ─?via=─▶ SaaS site ─br.js─ POST /api/track/click ─┐
 visitor ──────▶ tracking domain/<code> ──302──────────────┤
 mobile app ── POST /api/track/attribution / conversion ───┤
 Stripe ────── POST /api/stripe/webhook ───────────────────┤
 Apple / Google / RevenueCat ─ verified events ───────────┼─▶ apps/app
 PayPal / Wise ─ verified payout webhooks ────────────────┤        │
 owner / admin / partner ── UI + API ────────────────────┘        ▼
                                                        Postgres ◀── apps/worker
                                                        (pg-boss)       jobs + schedules
                                                                │
                                                                └─▶ PayPal / Wise payouts
```

## Processes and deployment

One Docker image serves every process:

| Command | Role |
|---|---|
| `node app/server/index.mjs` | TanStack Start app (Nitro Node server): UI, API, tracking, short links and webhook intake |
| `node worker/index.mjs migrate` | applies SQL migrations and installs queues, exits (Compose runs it first) |
| `node worker/index.mjs create-owner <email> [--replace]` | sets the instance owner, exits |
| `node worker/index.mjs create-network-key` | prints an Ed25519 key for the optional network connection, exits |
| `node worker/index.mjs` | pg-boss worker: billing events, approvals, payouts, reconciliation, notifications and maintenance |

Postgres is the only datastore and queue dependency. Queue state lives in the `pgboss` schema;
migration state lives in `drizzle.__drizzle_migrations`. Email delivery and external billing/payout
providers are optional integrations configured in the app or environment.

Vercel and Cloudflare have no long-running worker or Compose migration step. The first request after
a deploy applies pending bundled migrations under an advisory lock and installs the queues
(`server/db/setup.ts`). Requests work queued jobs after responding; a cron trigger calls
`/api/cron/tick` to queue every schedule due since the previous tick and drain the same queues. The
last tick is stored in `job_ticks`, so late or jittered triggers do not silently miss schedules.

## Workspace and plugin layout

| Path | Package / responsibility |
|---|---|
| `apps/app` | `@betterrewards/app`: React UI, server routes/functions, Drizzle adapters, billing and payout services, job handlers |
| `apps/worker` | `@betterrewards/worker`: long-running pg-boss process and CLI commands |
| `packages/core` | Pure business logic: attribution, commission planning, ledger transitions and reversals, payout batching, CSV, analytics interfaces and webhook signing. No Node, database or framework imports. |
| `packages/protocol` | Versioned `/v1` network wire types and Ed25519-signed client helpers |
| `packages/sdk` | `@betterrewards/sdk`: shared attribution constants/parsers and backwards-compatible Stripe helper re-exports |
| `plugins/clients/web` | `@betterrewards/web`: browser snippet (`br.js`), served at `/v1/br.js` |
| `plugins/clients/expo` | `@betterrewards/expo`: Expo/React Native client, native iOS/Android bridge and Config Plugin |
| `plugins/billing/stripe` | `@betterrewards/stripe`: reference attribution helpers for the customer's Stripe side, used by tests (not published) |
| `plugins/billing/apple-iap` | `@betterrewards/apple-iap`: App Store Server API client, StoreKit 2 JWS verification and attribution/amount normalization |
| `plugins/billing/google-play` | `@betterrewards/google-play`: Play Developer API v3 client, RTDN parsing and attribution/amount normalization |
| `plugins/billing/revenuecat` | `@betterrewards/revenuecat`: webhook authorization/parsing and event normalization |

Each plugin is an independent workspace package. `plugins/clients/` contains frontend SDKs;
`plugins/billing/` contains provider-specific verification and normalization. Heavy Expo, React
Native and native SDK dependencies stay out of the server deployment.

## Request paths

Public tracking and billing endpoints validate input, apply Postgres-backed fixed-window rate
limits and return without doing long-running work. Tracking endpoints emit CORS headers; browser
session and admin mutations use same-origin CSRF protection.

| Path | Host | What happens |
|---|---|---|
| `GET /`, `GET /join/$slug` | `APP_URL` | Public partner program directory and program application pages (indexable, with earnings estimator, dynamic FAQ and inline sign-in) |
| `GET /robots.txt`, `GET /sitemap.xml` | `APP_URL` | Crawler policy and dynamic XML sitemap of `/` and open `/join/$slug` pages |
| `POST /api/track/click` | `APP_URL` | Records a snippet, universal-link or install-referrer click; returns `clickId`, `cookieDays` and `attribution` |
| `GET /<code>` | `TRACKING_DOMAIN` | Records a short-link click; phones go to the owner's app (Android `intent:` / Google Play, iPhone code page) when it is set up, everyone else is redirected with `via`, `betterrewards_referral`, `br_days` and, for first-click programs, `br_first=1` |
| `GET /.well-known/apple-app-site-association`, `GET /.well-known/assetlinks.json` | `TRACKING_DOMAIN` | Universal Links / App Links files for the owner's app (404 until set up) |
| `GET /api/track/attribution?id=<clk_...>` | `APP_URL` | Returns public partner, discount, Stripe promotion code and mobile offer metadata for an active click (`click` is accepted as an alias) |
| `POST /api/track/attribution` | `APP_URL` | Exchanges a manually entered referral/coupon code for an attribution token without counting a link click; optionally binds a mobile account and returns Apple/Play attribution fields |
| `POST /api/track/conversion` | `APP_URL` | Verifies an iOS `transactionId` or Android `purchaseToken` with the official store API, then applies the canonical billing event |
| `POST /api/stripe/webhook` | `APP_URL` | Verifies the raw-body signature, records `stripe_events`, enqueues `stripe-event`, returns 200 |
| `POST /api/webhooks/apple` | `APP_URL` | Optional real-time Apple App Store Server Notifications V2 webhook; verifies JWS and applies the canonical event |
| `POST /api/webhooks/google-play?token=...` | `APP_URL` | Optional Google Play RTDN Pub/Sub push intake; verifies the token and package, then applies the canonical event |
| `POST /api/webhooks/revenuecat` | `APP_URL` | Verifies `Authorization: Bearer <secret>`, normalizes the event and applies the canonical pipeline |
| `POST /api/webhooks/paypal`, `POST /api/webhooks/wise` | `APP_URL` | Verifies payout webhooks and reconciles payout state |
| `/api/auth/*` | `APP_URL` | better-auth: magic link, Google sign-in and sessions |
| `GET` / `POST /api/cron/tick` | serverless | Runs due schedules and queues when authorized with `CRON_SECRET` |

## Attribution

1. A click receives a server-issued id (`clk_` plus 128 random bits). The instance records its time,
   so the attribution window is enforced server-side and cannot be extended by editing a URL.
2. The web snippet stores the id in a first-party cookie. The SaaS backend copies it into Stripe as
   Checkout, customer or PaymentIntent `metadata.betterrewards_referral` (inline code, no package);
   the snippet sets `client_reference_id` on Payment Links and pricing tables. The instance accepts
   either. `@betterrewards/stripe` is the in-repo reference used by the end-to-end tests.
3. Mobile clients can use the id as StoreKit 2 `appAccountToken` or Play `obfuscatedAccountId`.
   `POST /api/track/attribution` also returns the converted Apple UUID and supports binding an
   app-managed account id. `mobile_attribution_tokens` preserves that binding for renewals.
4. With `data-outbound`, the snippet adds `betterrewards_referral`, `br_days` and `br_first` to links
   crossing into another configured domain. The receiving snippet therefore keeps the same cookie
   lifetime and first-/last-click behavior.
5. The first attributed payment creates a referral. Later payments resolve through the existing
   referral without another cookie. For non-Stripe providers, the historical
   `referrals.stripe_customer_id` column stores a provider-prefixed customer key.
6. Core `decideAttribution` gives precedence to an existing referral, then a mapped promotion code,
   then an unexpired click. New referrals require an approved partner; suspended partners keep
   earning on customers they already referred.

For first-click programs, a later link is still recorded but does not replace the stored click. For
last-click programs it replaces both the cookie and the policy carried to outbound links. Browser
cookie lifetime is only a convenience: the server checks the original click timestamp again when a
payment arrives.

## Billing providers

Provider credentials can come from the environment or from encrypted database configuration.
Environment values take precedence. Database secrets are sealed with AES-256-GCM using a key derived
from `AUTH_SECRET`; `PREVIOUS_AUTH_SECRET` allows rotation without losing access to saved credentials.

### Stripe

`POST /api/stripe/webhook` only verifies, deduplicates and enqueues. The worker processes the stored
event with retries and clears its payload afterward.

| Event | Effect |
|---|---|
| `checkout.session.completed`, `checkout.session.async_payment_succeeded` | Attribution and one-time checkout earnings from exact line items |
| `invoice.paid` | Subscription first/renewal earnings, with customer, Checkout Session and discount attribution fallbacks |
| `payment_intent.succeeded` | Standalone PaymentIntent earnings (for example Elements/direct API); skipped when a Checkout Session or invoice owns the intent so it is not commissioned twice |
| `charge.refunded` | Reversal of the refunded share while pending (never a void: the refund can still fail), cumulative and safe on redelivery |
| `charge.refund.updated` | A refund that failed or was cancelled: voids its reversal, pending or approved (not paid), and the commission is back |
| `charge.dispute.created` | Reversal for the disputed amount (never a void: the dispute can still be won) |
| `charge.dispute.closed` | Won (or an inquiry closed without a chargeback): voids the dispute's reversal, pending or approved, and applies the charge's refunds again |
| `customer.subscription.updated`, `.deleted` | Referral subscription status |

### Apple, Google Play and RevenueCat

Apple, Google Play and RevenueCat translate their native payloads or verified API snapshots into
`CanonicalBillingEvent` values in `server/billing/canonical.ts`. The same code then updates referrals,
commissions, reversals, subscription state and notifications. Client-supplied amounts, currencies
and statuses are never trusted.

| Provider | Ingress and attribution | Reconciliation |
|---|---|---|
| Apple App Store | `POST /api/track/conversion` verifies a StoreKit transaction through the App Store Server API; attribution uses `appAccountToken` or a bound mobile account | `APPLE_IAP_SYNC_CRON` pulls signed Notification History for renewals, refunds and expirations |
| Google Play | `POST /api/track/conversion` verifies purchase tokens through Play Developer API v3; optional RTDN webhooks use `obfuscatedAccountId` and offer signals | `GOOGLE_PLAY_SYNC_CRON` reads the 29 days of voided purchases Google keeps, due subscription renewals, and the orders of pending commissions: a refund without revoke shows only there (`orders.get` says `REFUNDED`), never in voided purchases or RTDN, and so does a partial refund made in Play Console (`PARTIALLY_REFUNDED`), whose share of the commission is reversed |
| RevenueCat | `POST /api/webhooks/revenuecat` verifies the bearer secret and reads the `betterrewards_referral` subscriber attribute; supports App Store, Play, Test Store and Stripe Web Billing events | Provider webhooks are the primary ingress; event ids provide deduplication |

`billing_provider_events` records provider event deduplication, processing status and outcome.
`mobile_attribution_tokens` maps store account identifiers to clicks. Free trials and zero-price
transactions can lock a referral without creating an earning.

## Currencies

A commission is recorded in the currency the customer paid in, or for a flat rate in the rate's
currency, on every billing platform. Nothing converts a commission, a refund or a payout: payouts
are per currency, and PayPal or Wise handles the exchange. The owner's *display currency*
(`settings.display_currency`, unset until chosen) only changes how reports total: dashboard,
analytics and portal totals are converted with the ECB rates in `exchange_rates` (units per euro,
refreshed daily by the `exchange-rates` job and when stale), and amounts without a rate are listed
apart. See `services/exchange-rates.ts` and `packages/core/src/shared/fx.ts`.

## Commission ledger

`commission_entries` is append-only apart from forward-only state changes. Amount, partner, currency
and links never change. State moves `pending → approved → paid`, or `pending | approved → void`. A
database trigger enforces this, refuses deletes/truncation and records transitions in
`commission_entry_events`.

- Earnings start pending with `available_at = created_at + hold days` (snapshotted from program or
  partner terms).
- Each payment earns at most once through the unique `commission_entries.payment_key` index. Stripe
  payment ids and provider-prefixed store transaction keys share this invariant.
- A refund/dispute while pending appends a negative reversal. Stripe refunds and disputes, and
  Apple refunds, never void the earning, because a failed refund, a won dispute or Apple's
  `REFUND_REVERSED` can still undo them; other stores void it when fully refunded. A sale reversed
  in full stops counting as revenue and as a conversion in reports, as a voided one does.
- After approval, refunds are recorded but do not change the ledger (decision #5).
- `approve-due` approves entries whose hold period has elapsed.

## Payouts

`createPayoutBatch` groups approved entries not already in a live payout, per partner and currency,
nets reversals and applies per-currency minimums without FX. Partners without a usable payout method
or external id are held back.

A payout has one of three execution channels:

- **Manual** (`manual`): download the formula-injection-safe CSV, pay outside betterrewards, then mark
  the payout paid or failed. Paid entries become paid; failed entries return to the payable pool.
- **PayPal** (`paypal`): submit eligible payouts through PayPal Payouts and reconcile terminal states
  through verified webhooks or `payout-sync`.
- **Wise** (`wise`): submit eligible transfers through Wise Business and reconcile through verified
  webhooks or `payout-sync`.

API payouts are claimed into `submitted` under a row lock with a deterministic idempotency key before
any external call. Deterministic rejections return to pending; uncertain network/5xx outcomes stay
submitted for reconciliation, preventing duplicate transfers. Paid payouts queue a signed
`payout.confirmed` notification keyed by the partner's external id.

Core defines the `PayoutAdapter` extension point; the app's `payout-providers/` adapters implement
the concrete PayPal and Wise clients.

## Outbound webhooks

Built in, with no third-party service. Each delivery is a row in `webhook_deliveries`. Requests carry
`BetterRewards-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">` and `Idempotency-Key`.
Retries back off from 30 seconds, doubling up to 6 hours, for 24 attempts (about 3.5 days). Endpoint
secrets are derived from `AUTH_SECRET` and the endpoint id, so no endpoint secret is stored.

## Optional betterrewards.network connection

The network connection is off by default and has two configuration modes:

- `NETWORK_PRIVATE_KEY` (plus optional `NETWORK_PREVIOUS_PRIVATE_KEY` during rotation), never stored
  in the database; or
- one-click OAuth2 with PKCE, which stores the instance's Ed25519 private key and network match key
  encrypted in `network_connection`.

Both modes use the signed `/v1` protocol in `packages/protocol`. Production connects only to the
official network origin; loopback overrides are restricted to local development/tests. Each
instance binds to one network product; the product name, website, logo and about text come from
instance Settings and are published with `PUT /v1/product`. `network_connection` stores the bound
product id, slug and owning company name. Published data also includes listed program terms,
opt-in desensitized partner email hashes, application decisions, aggregate reports and verified
billing capabilities with the platforms each provider covers (Web, iOS, Android)—never customer
PII, Stripe ids or payout details.

## Jobs

Jobs are pg-boss queues in Postgres. Docker's worker registers handlers and UTC schedules. Serverless
deployments use the same handlers, queues and retry policy through short-lived ticks. Any deployment
can process work queued by another.

| Queue | Schedule (UTC env; default) | What it does |
|---|---|---|
| `stripe-event` | on demand | Process one recorded Stripe event |
| `notification` | on demand | Send one queued notification email |
| `approve-due` | `APPROVE_CRON` (`*/15 * * * *`) | Approve commissions after their hold period |
| `payout-batch` | `PAYOUT_BATCH_CRON` (off) | Create a payout batch |
| `payout-schedule` | `PAYOUT_SCHEDULE_CRON` (`0 6 * * *`) | On the owner's payout day, prepare a batch and queue notices |
| `payout-sync` | `PAYOUT_SYNC_CRON` (`*/10 * * * *`) | Reconcile submitted PayPal/Wise payouts |
| `apple-iap-sync` | `APPLE_IAP_SYNC_CRON` (`0 */12 * * *`) | Reconcile Apple Notification History |
| `google-play-sync` | `GOOGLE_PLAY_SYNC_CRON` (`15 */12 * * *`) | Reconcile Play voided purchases and due renewals |
| `exchange-rates` | `EXCHANGE_RATES_CRON` (`30 15 * * *`) | Fetch the ECB's daily reference rates for the display currency, once one is chosen |
| `store-info-sync` | `STORE_INFO_SYNC_CRON` (`40 4 * * *`) | Read the app's App Store listing for the app link page (iPhones and Android phones) |
| `webhook-delivery` | `WEBHOOK_DELIVERY_CRON` (`* * * * *`) | Send due outbound webhooks |
| `maintenance` | `MAINTENANCE_CRON` (`*/10 * * * *`) | Requeue stalled Stripe events; prune rate limits and network nonces |
| `program-sweep` | `PROGRAM_SWEEP_CRON` (`*/5 * * * *`) | Archive ended programs and deactivate their Stripe codes |
| `network-sync` | `NETWORK_SYNC_CRON` (`*/2 * * * *`) | Sync listings, applications and decisions; no-op when disconnected |
| `network-report` | `NETWORK_REPORT_CRON` (`20 0 * * *`) | Send the daily aggregate report; no-op when disconnected |

## Data model (main tables)

- **Auth:** `users`, `sessions`, `accounts`, `verifications`, `auth_rate_limits`.
- **Settings and programs:** `settings`, `programs`, `program_eligible_products`, `stripe_products`,
  `stripe_prices`.
- **Partners:** `partners`, `partner_overrides`, `referral_codes`, `promotion_codes`, `payee_details`,
  `partner_profiles`, `partner_proof_files`.
- **Tracking:** `clicks`, `referrals`, `stripe_events`.
- **Billing:** `billing_provider_configs`, `billing_provider_platforms`, `billing_provider_events`,
  `mobile_attribution_tokens`.
- **Ledger:** `commission_entries`, `commission_entry_items`, `commission_entry_events`.
- **Payouts and outbound webhooks:** `payout_batches`, `payouts`, `payout_items`,
  `payout_provider_configs`, `payout_provider_events`, `webhook_endpoints`, `webhook_deliveries`.
- **Network:** `network_connection`, `network_nonces`, `network_applications`.
- **System:** `audit_events`, `request_rate_limits`, `job_ticks`, `exchange_rates`.
- **Infrastructure:** pg-boss tables in `pgboss`; Drizzle migration history in
  `drizzle.__drizzle_migrations`.

## Analytics and privacy

Clicks live in Postgres behind the `AnalyticsStore` interface. The default store answers daily clicks,
non-bot visits and top referrers with SQL. Analytics never feed attribution. Raw click IPs are not
stored, only a keyed hash for deduplication. Provider secrets and partner payout/tax details are
encrypted at rest; processed Stripe event payloads are cleared.

## Key decisions

See [decisions/README.md](decisions/README.md).
