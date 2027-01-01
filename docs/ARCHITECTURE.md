# Architecture

betterrewards is a referral service that you run yourself or have hosted. One instance belongs to
one SaaS business and can run multiple programs. It is the source of truth for clicks, attributed
customers, the commission ledger and payouts. It accepts billing events from Stripe, Paddle, Polar,
Creem, Dodo Payments, Waffo Pancake, the App Store, Google Play and RevenueCat, and can pay partners manually,
through PayPal Payouts or through Wise. It does not hold funds itself.

The same code runs in two ways:

| | Standalone (default) | Shared database |
|---|---|---|
| Who runs it | one business, for itself | a host, for many businesses |
| Database | its own, with the one tenant `default` | one for all instances, each serving one tenant |
| Chosen by | leaving `TENANT_ID` unset | setting `TENANT_ID` for each instance |
| Runs on | Docker, Vercel or Cloudflare Workers | short-lived processes only, such as Workers: the long-running worker, and so Docker Compose, is standalone only |
| Managing tenants | nothing to manage | the host's own work: domains, sign-up, plans, suspension |

[betterrewards.network](https://betterrewards.network) hosts instances the second way. What it adds
is not in this repository; see [Tenancy](#tenancy) for where the line is.

```
 visitor ─?via=─▶ SaaS site ─br.js─ POST /api/track/click ─┐
 visitor ──────▶ tracking domain/<code> ──302──────────────┤
 mobile app ── POST /api/track/attribution / conversion ───┤
 Stripe / Paddle / Polar / Creem / Dodo / Waffo ─ webhooks ┤
 Apple / Google / RevenueCat ─ verified events ───────────┼─▶ apps/app
 PayPal / Wise ─ verified payout webhooks ────────────────┤        │
 owner / admin / partner ── UI + API ────────────────────┘        ▼
                                                         Postgres ◀── apps/worker
                                                         (pg-boss)       jobs + schedules
                                                                 │
                                                                 └─▶ PayPal / Wise payouts
```

## Processes and dependency

One Docker image serves every process: the TanStack Start app, the pg-boss worker, and the
`migrate`, `create-owner` and `reset-two-step` commands. Postgres is the only datastore and
queue dependency; queue state lives in the `pgboss` schema and migration state in
`drizzle.__drizzle_migrations`. Email and billing/payout providers are optional integrations.

Vercel and Cloudflare have no long-running worker or Compose migration step. The first request
after a deploy applies pending bundled migrations under an advisory lock and installs the queues
(`server/db/setup.ts`). Requests work queued jobs after responding; a cron trigger calls
`/api/cron/tick` to queue every schedule due since the previous tick and drain the same queues. The
last tick is stored in `job_ticks`, so late or jittered triggers do not silently miss schedules.

## Workspace and plugin layout

`apps/app` holds the UI, server functions, routes, Drizzle schema, services, provider adapters and
job handlers. Each billing provider has its own folder under `server/billing/providers/` (`stripe`,
`paddle`, `polar`, `creem`, `dodo`, `waffo`, `app-store`, `google-play`, `revenuecat`) with its settings,
event processing and a `connector.ts`; see [Billing providers](#billing-providers). `apps/worker` is
the long-running process and CLI. `packages/core` is pure business logic with no Node, database or
framework imports. `plugins/clients/` contains the browser and Expo SDKs; `plugins/billing/`
contains provider-specific verification and normalization (`standard-webhooks` is the signature
scheme Polar and Dodo Payments share); `plugins/imports/` reads other affiliate platforms. Each plugin is an independent workspace package, and heavy
Expo/React Native dependencies stay out of the server deployment.

## Request paths

Routes live in `apps/app/src/routes`; validation and orchestration live in `server/services`.
Public tracking and billing endpoints validate input, apply Postgres-backed fixed-window rate
limits and return without doing long-running work. Tracking endpoints emit CORS headers; browser
session and admin mutations use same-origin CSRF protection. Read the route files for the current
path list.

## Attribution

1. A click receives a server-issued id (`clk_` plus 128 bits). A link click's id holds the
   partner's number and the time of the click, enciphered with a key from `AUTH_SECRET`
   (`server/tracking/click-ids.ts`): a visitor can neither read, make up nor change it, so the
   attribution window is enforced server-side and cannot be extended by editing a URL. An entered
   code's id is random. The click is also recorded in `clicks`, and attribution goes by that row;
   `findClick` is the one way it looks clicks up, and reports an id that says something else.
2. The web snippet stores the id in a first-party cookie. The SaaS backend copies it into Stripe as
   Checkout, customer or PaymentIntent `metadata.betterrewards_referral`; the snippet sets
   `client_reference_id` on Payment Links and pricing tables. The instance accepts either.
   `@betterrewards/stripe` is the in-repo reference used by the end-to-end tests.
   Paddle, Polar, Creem, Dodo Payments and Waffo Pancake carry the same key in their checkout
   metadata (`custom_data` on Paddle).
3. Mobile clients can use the id as StoreKit 2 `appAccountToken` or Play `obfuscatedAccountId`.
   `POST /api/track/attribution` also returns the converted Apple UUID and supports binding an
   app-managed account id. `mobile_attribution_tokens` preserves that binding for renewals.
4. With `data-outbound`, the snippet adds `betterrewards_referral`, `br_days` and `br_first` to links
   crossing into another configured domain. The receiving snippet keeps the same cookie lifetime
   and first-/last-click behavior.
5. The first attributed payment creates a referral. Later payments resolve through the existing
   referral without another cookie. `referrals.customer_key` is the Stripe customer id, or a
   provider-prefixed key for every other provider (`paddle:…`, `polar:…`, `creem:…`, `dodo:…`,
   `waffo:…` with a hash of the email Waffo knows the customer by, `apple:…`, `gplay:…`, `rc:…`).
6. Core `decideAttribution` gives precedence to an existing referral, then a mapped promotion code,
   then an unexpired click. New referrals require an approved partner; suspended partners keep
   earning on customers they already referred.

For first-click programs, a later link is still recorded but does not replace the stored click. For
last-click programs it replaces both the cookie and the policy carried to outbound links. Browser
cookie lifetime is only a convenience: the server checks the original click timestamp again when a
payment arrives.

## Billing providers

Provider credentials can come from the environment or from encrypted database configuration.
Environment values take precedence. Database secrets are sealed with AES-256-GCM using a key
derived from `AUTH_SECRET`; `PREVIOUS_AUTH_SECRET` allows rotation without losing access to saved
credentials.

Every provider implements the `BillingConnector` interface (`server/billing/connector.ts`) on top
of its client-safe entry in `lib/billing-providers.ts` (name, tracking proof, default platforms,
setup page, guide): its connection state, its setup page (`admin`), recent events, webhook and
mobile conversion ingress, and the optional capabilities it has: an event `inbox` worked off a
queue (Stripe), a scheduled `sync` (App Store, Google Play), `promotionCodes` (Stripe, Paddle,
Polar, Creem, Dodo Payments, Waffo Pancake) and `store` catalog
and offer mirroring (App Store, Google Play; `server/billing/store.ts`).
`server/billing/connectors.ts` is the one list of them, keyed by `BillingProvider`
(`lib/provider-ids.ts`); onboarding, the setup pages, the instance capabilities, webhook/conversion routing, the jobs and
core services read it rather than naming providers. Core services (programs, partners, codes,
account lifecycle) see a program's coupon and partner promotion codes only as the
`PromotionCodeIssuer` port (`server/billing/promotion-codes.ts`), resolved through the registry.

Billing connectors and payout channels answer the same setup contract, `ProviderAdmin`
(`server/provider-admin.ts`): the page's view, saving settings validated by the provider's own
schema, disconnecting and testing. Each provider's `fns.ts` declares its server functions as
one-liners over the shared actions in `server/provider-actions.ts`, which infer the provider's own
types; actions whose result is the same for all (disconnect, event retry, platforms) are dispatched
by id in `server/fns/providers.ts`. A provider folder holds `connector.ts` (or `provider.ts`),
`env.ts` (collected by `billing/env.ts` or `payout-providers/env.ts` into `server/provider-env.ts`),
`config.ts`, `schema.ts` (client-safe form input), `fns.ts` and its processing code; nothing outside
`server/billing/` and `server/payout-providers/` imports a provider folder
(`apps/app/test/unit/repo-invariants.test.ts`). Owner-entered credentials for every billing provider
(including Stripe) and payout channel go through one sealed store (`server/provider-config.ts`).

Adding a billing provider: its id in `lib/provider-ids.ts`, its entry in `lib/billing-providers.ts`,
its folder (`connector.ts`, `env.ts`, `config.ts`, `schema.ts`, `fns.ts`), one line each in
`billing/connectors.ts` and `billing/env.ts`, its setup page and component, and its messages.

Every provider records inbound events in one shared log, `billing_events` (`server/billing/events.ts`).
Stripe's webhook route only verifies, deduplicates and enqueues into `billing_events` with its
`payload`; its connector's `inbox` processes the stored event from the `stripe-event` queue with
retries and clears its payload afterward. Every other provider is applied while its request is
answered: Paddle, Polar, Creem, Dodo Payments and Waffo Pancake through one shared intake
(`server/billing/web/ingest.ts`), the stores and RevenueCat through their own. They translate
their native payloads or verified API snapshots into `CanonicalBillingEvent` values in
`server/billing/canonical.ts`. Both paths write through the same kernel,
`server/billing/ledger.ts`: creating a referral (attribution, self-referral blocking), recording an
earning once per payment across every key it has, and reversing or restoring it. Stripe keeps
only what is Stripe's own (line items, promotion codes, disputes and failed refunds, event
ordering). Client-supplied amounts, currencies and statuses are never trusted.

A refund or dispute that can be taken back **reverses** with a negative entry rather than voiding
the earning: a Stripe refund can fail, a dispute can be won, and Apple can send `REFUND_REVERSED`.
Other full refunds void it. Google Play reconciliation also reads `orders.get`, because a refund
without revoke or a partial refund appears there but not in voided purchases or RTDN.

`billing_events` records provider event deduplication, processing status and outcome across every
billing provider. `mobile_attribution_tokens` maps store account identifiers to clicks. Free trials
and zero-price transactions can lock a referral without creating an earning. Provider-specific
ingress and reconciliation code lives in `server/billing/providers/` and, dependency-free and
testable on its own, in `plugins/billing/` (signature and JWS verification, payload parsing and
classification).

`store_products` holds the App Store subscriptions (App Store Connect API, Team key) and Google
Play base plans the instance imported, with their billing periods. `program_store_products` is
what each program pays on, with an App Store product's referral product; a store purchase of a
product the program did not pick earns nothing (`server/services/terms.ts`). The
`store-offer-sync` job mirrors a program's discount into the stores through each store connector's
`store` capability (`providers/<store>/store.ts`) and records what it created in
`program_store_offers`, so it can take exactly that down again (`server/services/store-offers.ts`).
See [Products and store offers](guides/products-and-store-offers.md).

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
- The duration anchor is the earlier of the referral's first recorded earning and
  `referrals.earned_since` (core `firstEarnedAnchor`; the column is set only by the import, for
  customers who first paid on the old platform). `planEarning`'s `firstEarnedAt`, the
  `commission.created` event's `first_sale`, the entries list's renewal flag and the
  first-payment commission email all read that anchor, so an imported old customer is not paid
  as new again by a first-payment or fixed-months program.
- Each payment earns at most once through the unique `commission_entries.payment_key` index. Stripe
  payment ids and provider-prefixed store transaction keys share this invariant.
- A refund/dispute while pending appends a negative reversal. Stripe refunds, Apple refunds and
  disputes a web provider reports never void the earning; other refunds void it when they add up
  to the whole payment. A sale reversed
  in full stops counting as revenue and as a conversion in reports, as a voided one does.
- `test` marks an entry whose payment was made in the provider's test or sandbox mode (the event's
  `environment` is not `Production`), and never changes. Such entries behave like any other, so the
  whole flow can be tried, but lists, exports and emails label them and the daily report leaves
  them out. Void them before the first real payout.
- After approval, refunds are recorded but do not change the ledger (decision #5).
- `approve-due` approves entries whose hold period has elapsed.
- Commission terms layer **partner → group → program**, field by field: a partner's own override
  (`partner_overrides`) wins over their group's (`partner_groups`), which wins over the program's.
  Core `layerOverrides` merges the two override layers (a rate is replaced whole; 0% and 0 hold days
  are values, not "unset"), and `loadPartnerTerms` — the only terms read for calculation — joins the
  group and returns the layered override, so `planEarning` is unchanged. A group belongs to one
  program: the composite foreign key `partners (tenant_id, group_id, program_id) → partner_groups
  (tenant_id, id, program_id)` keeps a partner in a group of their own program, and deleting a group
  first moves its members out in the same transaction. Changing terms or moving partners affects
  later payments only; recorded entries never change. Everything that tells a partner their own
  terms — the portal, onboarding's joined programs, the approval email — reads `effectiveTerms` (one
  query for many partners); the public join page, the public directory and the Admin API's `GET
  /programs` keep the program's terms. A partner never sees a group: its name and id are absent from
  portal results, emails, exports and the Admin API.

## Importing partners and customers

Bringing partners and customer ownership over from another tool; it never writes commissions.
Every import runs on the same standard rows (core's `imports/rows.ts`: a line, the source's
cells, trimmed text per field), whatever they were read from. A CSV is one source
(`services/import-rows.ts`): the published format — headings, aliases, samples — is
`lib/import-format.ts`, documented in the guide, and only ever gains columns.

Another platform's API is one more source of the same rows, not a second import. Each platform is
a package in `plugins/imports/<platform>` that implements core's `ImportSource` (`client.ts` reads
the API, `rows.ts` turns its data into rows without network) and is listed once in
`services/import-sources.ts`. What reading any of them takes — every page or an error, waiting at a
rate limit, trying again after an outage — is core's `imports/api.ts`. It reports what it left out, and writes what has no equivalent here
into the cell as words, so the plan refuses that row instead of importing something else. Its
tables use the CSV headings, so skipped rows can be corrected and uploaded as a file. The owner's
key travels with each request, preview and import alike, and is never stored; the platform is read
again for the import. A platform may hold 10,000 rows per table, because it cannot be split.

`services/import-plan.ts` decides, without a database: rows and a bulk-read snapshot in, one
action or one error per row out. Preview and import share it, so good rows import while bad
ones are reported. Partners are decided first and customers against the outcome: a customer may
belong to a partner the same import creates, and one whose partner's row was skipped is an
error that names that row, never a match on whoever holds the code here. Codes and emails
claimed earlier in the file are tracked, and a generated code avoids every code the file lists.

`services/import.ts` reads the snapshot and writes the plan. The browser parses a file only to
show its headings and match the columns; the server re-parses the raw text and re-validates the
mapping and the limits (2,000 rows, 1 MB per file). The import takes a per-program advisory
lock, re-reads the state and re-plans inside its transaction, then writes in batches (no query
per row): groups the program lacks (only those new partners are in, with the terms the preview
asked for), partners, overrides and referral codes with conflict read-back, one batched
`partner.updated` delivery per changed partner (`enqueueWebhookEvents`; `partner.applied` is
never sent for imports), customers, and one audit record per file with counts only. A conflict
that slips past the plan rolls the whole import back, and rerunning it is always safe: an
existing partner keeps status, name, group, terms and external id and only gains missing codes,
and a customer already with the same partner is unchanged (with another partner it is an error,
never a reassignment).

Discount codes partners already share are linked after the commit (`services/discount-links.ts`),
a portion per request driven by the page: each is looked up by its text through
`PromotionCodeIssuer.findPromotionCodes` and recorded as `mapped`; nothing is created in the
provider. Codes that could not be linked are listed, and running the import again asks only for
those. A partner who brings a code is left out of the promotion-code jobs below.

Customer ids become `customer_key`s through one table (`CUSTOMER_KEY_PROVIDERS`) that reuses
each web provider plugin's own key function — only for providers connected on the instance —
with the documented id shape checked first (`cus_…`, `ctm_…`, `cust_…`; Polar documents no
prefix, Waffo Pancake's customer id is an email address). An imported referral has `source = manual`; with a first payment date its
`created_at` is that date (so overview, analytics, Admin API reports and portal counts place
the customer then, not on import day) and `earned_since` carries the same instant; without a
date both fall back to the import moment and the customer counts as new. After the commit,
promotion codes for changed partners of discount programs are queued in portions on the
`promotion-code` queue (the handler calls `ensurePromotionCode`; the worker runs that queue
one job at a time, and pg-boss retries failures), and approval emails are an opt-in per
partner. Guide: [guides/import-partners.md](guides/import-partners.md).

## Start emails

`services/start-emails.ts` finds partners who were welcomed and have fewer than 3 visits and no
entered codes or customers, and queues `partner_start` (days 3 to 7 after the welcome email) and `partner_check_in`
(days 10 to 17). One SQL condition (`due`) decides it, in the sweep and again in the update that
takes the email right before it is sent, so a start in between cancels it and two jobs cannot send
it twice; a failed send gives it back. They count from `partners.welcomed_at`, not from the approval,
so a quiet import or switching them on never mails old partners. The upper bounds do the same after
an outage. `startFacts` (services/notifications.ts) gathers what the first one says from settings,
terms, prices, materials and the partner's profile. Each carries `List-Unsubscribe` headers; the
link is an HMAC of the partner id, opening it changes nothing, and a POST stops them for that
address in every program.

## The product page

What an owner tells about the product (**Product page** in the console): a tagline, a description, who it
is for (`settings`) and up to six pictures (`services/product-images.ts`: `product_images`, with
the bytes in `product_image_files`). The join page shows them, and `GET /api/v1/instance` gives
them to partner directories. The description is a small part of Markdown that `lib/rich-text.ts`
reads into data and `components/rich-text.tsx` renders as elements, so nothing typed becomes HTML.
Pictures are public, at an address that carries the file's hash (`server/public-image.ts`, as the
logo), so browsers and caches keep them for good. The browser makes them at most 1600 pixels long
before the upload; the server reads the type and the size from the file itself.

## Partner materials

`services/materials.ts` holds what a program's partners can post as-is: copy text, a
page on the owner's site, and downloadable images (`program_materials`, one check
constraint on the shape each kind must have; image bytes in `program_material_files`,
as with `brand_logos`, so no list query selects them). At most 50 per program, enforced
inside the create transaction under a lock on the program row, so two racing adds
cannot both take the last place. Image uploads sniff PNG/JPEG/WebP magic bytes (the
shared `lib/image-sniff`, also used by the brand logo and partner proofs), reject
anything over 2 MB or whose declared type disagrees, and never trust the file name;
the upload routes (`POST /api/materials`, `POST /api/materials/$id` to replace) follow
the logo/proof routes (staff role, size capped before the body is read, the app's
same-origin CSRF middleware). Audit records carry the program and kind only, never the
body.

Text fills `{link}` (the partner's short link when there is one, else their `?via=`
link — the share kit's choice) and `{code}` in the portal with the pure
`fillMaterialText` (`lib/materials`): one pass, every occurrence, values inserted
literally and never rescanned, unknown braces left as written. A text without
`{link}` copies exactly as written (the admin form hints at this but still saves);
a partner with no working link (a closed program) is shown the text but never a copy button
for it. A link material must sit on the program's own site — same host as the
destination (a leading `www.` ignored) or a subdomain, same port, https unless the
destination is http, no credentials — checked by the host rule `isHostnameOnSite`
(`lib/links`, shared with the install check); any `via` in the saved URL is dropped
and each partner's own is stamped on with `buildPartnerMaterialLink`, the same
stamping `buildPartnerLink` (the portal's link builder) uses, keeping any query and
`#hash`. If the destination later moves to another site, the re-check hides those
link materials from partners (`listOfferedMaterials`) and flags them on the admin
page (`linkStale`) for the owner to fix or delete.

`GET /api/materials/$id` serves an image to staff, or to a partner who is an earning
member of its program — approved, or suspended (the portal still shows suspended
partners their links and materials, since their existing customers keep earning) —
and has not left it. Everyone else, signed out included, gets the same 404 as a
missing id. The check runs on the metadata row before any byte loads; the response
carries `private, no-cache` and an ETag from the image hash, so access is re-checked
on every use, and a matching `If-None-Match` answers 304 only after that check.
`?download=1` switches the disposition to attachment with a name derived from the
id and sniffed type. The portal loads materials on the server only for earning,
non-departed members, below the program's notes (`promoNotes`, now labelled
"Notes for partners" so it cannot be confused with the materials themselves). The
Admin API gains no materials endpoints and email does not change.
Guide: [guides/tracking-and-domains.md](guides/tracking-and-domains.md).

## Risk hints

`services/risk.ts` computes hints a person looks at before approving or paying; nothing is blocked,
withheld or suspended automatically, and partners never see a hint (the portal and the Admin API
results are unchanged). The `risk-sweep` job runs every 6 hours (`RISK_SWEEP_CRON`) and on demand
from Partners → Risk hints, under an advisory lock so two sweeps never overlap; pending partners
are checked, rejected and departed ones are not. Each hint is one `risk_flags` row, unique per
partner, kind and subject (the other account for a shared payout, the matched domain for a one-time
email, the UTC month for the monthly two), with typed evidence parsed by zod when read.

- **Shared payout details** compare accounts, in memory: the bulk reader in `services/payees.ts`
  decrypts in portions and hands out only core's comparison keys (`packages/core/src/rules/risk.ts`
  — PayPal email or payer id, Wise email, bank account with its bank/routing code, Alipay id;
  `other` and free text never compare). No fingerprint is stored, so a key rotation changes
  nothing; when details cannot be decrypted the account counts as unknown and its hints stay.
  Evidence lists the other account's partner ids only — payout details never reach flags, events,
  audit records or logs. Deleting an account deletes its hints and hints naming it.
- **One-time email domains** check the partner and account addresses against a vendored CC0 list
  (`services/data/disposable-domains.txt`, refreshed by `pnpm --filter @betterrewards/app
  refresh-disposable-domains`), loaded lazily inside the sweep only, never in a page bundle.
- **Paid-search clicks** are counted as they are recorded and read by partner and UTC month over
  the last two months (non-bot clicks whose recorded landing URL carries `gclid`, `gbraid`,
  `wbraid`, `msclkid` or a paid `utm_medium`; `fbclid` is ignored). Short-link clicks copy only
  those parameters from the request into the recorded landing URL — the redirect itself is
  unchanged and a custom short link on the owner's own site may drop them. Evidence is the month, the count, the parameters seen and one
  landing page without its query string.
- **Blocked self-referrals** count the ledger's `referral.self_blocked` audit records by month.

Dismissed and confirmed hints keep their status across sweeps (only evidence and last-seen move);
a cleared hint found again reopens. Open shared-payout and disposable-email hints no longer found
clear themselves; monthly hints never auto-clear. Dismissing stores an optional staff note on the
flag (never in audit); confirming suspends through `setPartnerStatus` and changes the flag in that same
transaction. Open hints of partners who left or were rejected close at the next sweep, and an account
sharing its payout destination with many others gets at most five hints for it. New and reopened hints emit `partner.flagged` (ids and kind only) in the
sweep's transaction; chat destinations get one summary message when a sweep finds more than five.
The risk page, the partner page's open-hint card and a warning label on payable payout rows are
the surfaces; all are staff-only. Guide: [guides/risk-hints.md](guides/risk-hints.md).

## Payouts

`createPayoutBatch` groups approved entries not already in a live payout, per partner and currency,
nets reversals and applies per-currency minimums without FX. Partners without a usable payout method
or external id are held back.

A payout has one of three execution channels:

- **Manual** (`manual`): download the formula-injection-safe CSV, pay outside betterrewards, then
  mark the payout paid or failed. Paid entries become paid; failed entries return to the payable
  pool.
- **PayPal** (`paypal`): submit eligible payouts through PayPal Payouts and reconcile terminal states
  through verified webhooks or `payout-sync`.
- **Wise** (`wise`): submit eligible transfers through Wise Business and reconcile through verified
  webhooks or `payout-sync`.

API payouts are claimed into `submitted` under a row lock with a deterministic idempotency key
before any external call. Deterministic rejections return to pending; uncertain network/5xx outcomes
stay submitted for reconciliation, preventing duplicate transfers. Paid payouts queue a signed
`payout.confirmed` notification keyed by the partner's external id.

Core decides which payee methods a set of channels covers and which channel pays a method
(`packages/core/src/payouts/channels.ts`). The channels themselves are listed once in
`apps/app/src/lib/payout-channels.ts`, keyed by the protocol's `PayoutProvider`; each lives in its
own folder under `server/payout-providers/providers/` (`paypal`, `wise`), implements
`PayoutProviderModule` (`types.ts`: whether it is on, a `PayoutProviderClient` to test, submit,
sync and verify webhooks, and the same `ProviderAdmin` setup contract as a billing connector) and
is registered in `registry.ts`. The manual PayPal batch file lives with PayPal too
(`providers/paypal/batch-file.ts`).

## Outbound webhooks

Built in, with no third-party service. Each delivery is a row in `webhook_deliveries`. Requests
carry `BetterRewards-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">` and `Idempotency-Key`.
Retries back off from 30 seconds, doubling up to 6 hours, for 24 attempts (about 3.5 days). Endpoint
secrets are derived from `AUTH_SECRET` and the endpoint id, so no endpoint secret is stored.
Finished deliveries are pruned by `maintenance` after 90 days; pending ones never are.

Sale events (`commission.created`, `commission.reversed`) are queued by the billing ledger kernel
(`server/billing/ledger.ts`) inside the same transaction that writes the entry, so every provider
gets them and a rollback leaves none; callers only wake delivery (`deliverWebhooksSoon`) after
their transaction commits. `partner.applied` is queued where a pending application is saved. The
typed payloads live in `packages/core/src/webhooks/outbound.ts`; events carry ids and amounts only,
never names or emails, and are reminders rather than an accounting feed (a restored commission
emits nothing).

`webhook_endpoints.kind` is `webhook`, `slack` or `discord`, on the same delivery pipeline. A
chat URL is a credential: it is sealed with `sealSecret` (own purpose, `PREVIOUS_AUTH_SECRET`
still opens it) and only a masked form is stored in `url`. Chat destinations receive only the
people-readable events (`commission.*`, `partner.applied`, `partner.flagged`, `payout.confirmed`); `*.updated` never
goes to chat. At send time `deliverDueWebhooks` looks names up by the payload's ids, renders a
pure function (`server/services/chat-messages.ts`: escaping, platform length limits, the owner's
locale, an admin link) and POSTs `{ text }` to Slack or `{ content, allowed_mentions: { parse: [] } }`
to Discord with no signature header. The Admin API lists, creates and deletes `webhook` endpoints
only.

## Admin API and sign-in from outside

Services outside the instance, such as a partner directory, a hosting provider's console or the
owner's scripts, use generic integration points. They never use code inside the instance.

- The **Admin API** (`server/api/`, routes under `routes/api/v1/`) authenticates a Bearer token:
  one the owner created under Settings → API (`api_tokens`, SHA-256 hashed) or the host's
  `ADMIN_API_TOKEN`. Each token is limited to its scopes (`server/api/scopes.ts`). Endpoints read
  through `services/instance-info.ts` (product, capabilities, program terms, partner pages and
  account summaries, daily reports). They manage webhook endpoints, and accept partner
  applications (`services/applications.ts`). Applications become ordinary memberships with
  `source`, `source_ref` and `source_attributes`. The OpenAPI document is generated from the same
  zod schemas (`server/api/openapi.ts`).
- **Change webhooks** (`services/change-events.ts`) queue thin `instance.updated`,
  `program.updated` and `partner.updated` deliveries on the outbound webhook pipeline. Readers
  fetch the current state, and catch up with `updated_since`.
- **OIDC sign-in** is better-auth's generic OAuth provider (`OIDC_*`). It opens partner sessions
  only, unless `OIDC_ALLOW_STAFF`. `/login?provider=oidc` starts it directly. `OIDC_ONLY` turns
  the other ways in off.

Guide: [guides/admin-api.md](guides/admin-api.md).

## Jobs

Jobs are pg-boss queues in Postgres. Docker's worker registers handlers and UTC schedules.
Serverless deployments use the same handlers, queues and retry policy through short-lived ticks.
Any deployment can process work queued by another. A job that fails is retried from 15 seconds,
doubling up to an hour, for just over a day. Docker's worker retries on time. A serverless instance
retries at its next tick, or on time where its host passes the `WAKE` binding (`jobs/wake.ts`; see
[Tenancy](#tenancy)). Queue names, handlers and cron defaults are
declared in `server/queue.ts`, `server/jobs/index.ts` and `server/jobs/schedules.ts`; read those
files for the current list.

## Data model

The tables are declared in `apps/app/src/server/db/schema/` and migrated under
`apps/app/src/server/db/migrations/`. pg-boss owns the `pgboss` schema. One migrator
(`server/db/migrate.ts`) serves Docker's `migrate`, serverless setup and the tests. It records
each migration in `drizzle.__drizzle_migrations` as drizzle does, but treats a migration as
applied when a row has its hash or its journal `when`, not when it is older than the newest row.
A database that skipped a migration therefore still gets it.

## Tenancy

Every row belongs to one tenant: one business, with its own users, programs, billing accounts and
ledger. A **standalone** instance, the default, has a database of its own with the one tenant
`default`, and needs no configuration for it. Whoever hosts many businesses can keep them in one
**shared database** instead, and sets `TENANT_ID` for each instance. `TENANT_ID` only says which
tenant the instance serves: the tenant must exist already, and it turns on nothing else.

What the app does, in both cases:

- **Rows.** Each table has a `tenant_id` that the database fills in from the connection
  (`db/schema/tenants.ts`), so queries do not mention it. Identifiers from outside (emails, slugs,
  provider ids) are unique within a tenant. Every foreign key includes the tenant, because the
  database checks them past row-level security.
- **Isolation.** Row-level security shows and accepts only the connection's tenant. The connection
  names it in `app.tenant_id` with every query, in the same round trip and for that transaction
  only (`db/tenant-client.ts`), so it is safe behind a transaction pooler. A connection that names
  no tenant sees nothing.
- **Jobs.** A tenant's queues are named `<queue>/<tenant>` and pg-boss's tables have the same
  policies. Each tenant's jobs are worked by its own ticks; the long-running worker refuses to start
  with `TENANT_ID` set, so Docker Compose, which does not pass it on, is always standalone.
- **The rest.** Advisory locks and state kept in memory include the tenant. `AUTH_SECRET` stays per
  instance: tenants share a database, not keys or sessions.

The owner of the tables is not subject to the policies. A standalone instance normally connects as
the owner, so nothing changes for it. With `TENANT_ID` set, the app refuses to start on a role that
bypasses them, on a tenant that does not exist, and on a database with pending migrations.

What it leaves to the host is everything about managing tenants: which address belongs to which
tenant, sign-up, plans, suspension and backups. The host works with the database's owner role and
this contract:

| | |
|---|---|
| `APP_DATABASE_ROLE=<role> pnpm db:migrate` | Before each deploy: applies migrations, then `grant_app_role(<role>)`. |
| `select create_tenant('<id>')` | Lowercase letters, digits and dashes, up to 63 characters. |
| `select delete_tenant('<id>')` | Deletes everything the tenant has, its ledger and jobs included. |
| `pg_dump --enable-row-security` as the app's role, with `PGOPTIONS='-c app.tenant_id=<id>'` | One tenant's export. Restored into an empty database and after `select adopt_tenant('<id>')`, it is a standalone instance. |
| `DATABASE_URL`, `TENANT_ID` | Per instance: the shared database as the app's role, and the tenant. |
| `DOMAINS` (Workers binding, optional) | Per instance: `connect`, `status` and `disconnect` for the short-link domain its owner saves (`DomainsBinding` in `server/runtime.ts`). The host routes the domain to the instance, gets its certificate and says which CNAME to show, with an optional link that adds it at the owner's DNS provider. Without it the console says domains cannot be connected. |
| `WAKE` (Workers binding, optional) | Per instance: `at(time)` runs its scheduled tick once more at that time (`WakeBinding` in `server/runtime.ts`). The app asks for it when a job waits for a retry, at most 6 hours ahead. Without it the retry waits for the next cron tick. |

A host that wraps the app in a Worker of its own builds it with `node scripts/worker/build.mjs`
([source](../scripts/worker/build.mjs)), which also writes the Admin API's `openapi.json`. Nothing is
published: the host builds it from the commit it chooses.

A new table gets `tenantId()` and `tenantScoped()`, and refers to others with `tenantReference()`;
`test/db/tenancy.test.ts` fails without them. Amounts of money are `minorUnits()`, 64 bits.
Row-level security keeps Postgres from using an index on an expression such as `lower(email)`, so a
lookup in a table that grows with traffic needs a plain column. Most tests run as one tenant of a
shared database, the stricter of the two setups.

## Analytics and privacy

Clicks live in Postgres behind the `AnalyticsStore` interface. Recording one writes its row in
`clicks`, for attribution, and adds it to two tables of counters in the same statement:

- `click_daily`: link clicks, non-bot visits and entered codes per partner and UTC day.
- `click_sources_daily`: the same day's clicks by referring host, channel tag and paid-search
  parameters. Referrers and tags come from the browser, so a partner's day names at most 200 of
  each kind; the rest count as `(other)`.

Reports, the Admin API and the paid-search hints read the counters only, in whole UTC days, so they
cost the same however many clicks there were. Analytics never feed attribution. Clicks store no IP address, not even a hash, and no user agent. Provider secrets and partner payout/tax
details are encrypted at rest; processed Stripe event payloads are cleared.

## Key decisions

See [decisions/README.md](decisions/README.md).
