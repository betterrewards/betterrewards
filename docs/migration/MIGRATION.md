# Migration plan (Phase 1)

Source: predecessor project, branch `modern` @ `16debc4` (see `INVENTORY.md`).
Target: this repository, fresh history.

Status: **draft for review at CHECKPOINT 1.** Decisions marked *(proposed)* wait on the open
questions in section 5.

## 1. What changes conceptually

The source is a **multi-tenant marketplace that holds money**. Companies pay the platform a
monthly statement plus a platform fee, and the platform pays partners from its own Wise balance.
better-rewards is a **single-business, self-hosted ledger that never holds money**: the SaaS owner
runs it next to their own product, it reads their own Stripe account, and it tells them whom to
pay.

So the migration ports the **engine** (attribution, commission rules, holding period, refunds,
Stripe ingestion, partner/owner UI). It removes the **marketplace and money-movement layer**
(verification, eligibility review, monthly statements, platform fee, settlement collection,
payment default, Wise, public discovery). Those go to the "move to platform repo" list in section 4.

## 2. Target architecture decisions

| Topic | Decision | Why |
|---|---|---|
| Runtime | Node 24 LTS, pnpm 11.4 (same as source), Postgres 17 | Source already pins these; one container image for app + worker |
| Web framework | TanStack Start **1.169.x stable** + Router (exact pins), Vite 8, Nitro node preset, `node .output/server/index.mjs` | Brief; the source UI already uses Start, so routes/components port with little churn |
| API | Start server routes (`createFileRoute(...).server.handlers`) under `/api/v1/*`, `/api/stripe/webhook`, `/api/track/*` | Brief. **No Hono:** nothing in the source needs it once the separate API Worker is gone. The Hono RPC client is replaced by server functions plus a small typed `fetch` wrapper. |
| Host routing | One app serves `APP_URL` (dashboard, portal, API) and optional `TRACKING_DOMAIN` (short links). A request middleware dispatches on `Host`. | Brief principle 5 |
| DB | Drizzle ORM + `postgres.js`, fresh migrations starting at `0000_init` (source history not replayed) | Brief; the source's 20 migrations encode marketplace history we drop |
| Jobs | **pg-boss** (see paragraph below) | — |
| Analytics | `AnalyticsStore` interface in `packages/core`, Postgres implementation in the app (`clicks` table + SQL rollups) | Brief; replaces Analytics Engine, which never had real dashboard wiring (mock data) |
| Outbound webhooks | Built-in: `webhook_endpoints`, `webhook_deliveries`; HMAC-SHA256 signature over `timestamp.body`; delivered by worker with exponential backoff | Brief; source has none |
| Auth | better-auth (same lib as source) in `apps/app`: email+password by default, optional magic link (SMTP) and Google | Q8 |
| Lint/format | *(superseded by 5c Q21: oxlint + oxfmt)* **Biome** (single dev dependency) instead of the source's ESLint + typescript-eslint + Prettier + shared `@lym/config` | Source config is brand-namespaced and spread over five packages; Biome covers lint + format, including React hooks rules, with one pinned binary |
| Task runner | plain `pnpm -r` (topological) instead of Turborepo | six workspaces; caching not worth a dependency |
| Tests | Vitest 4 for unit + integration (real Postgres from docker-compose / CI service). The E2E flow test calls the real route handlers in-process with signed Stripe fixtures. | Source's Playwright-API harness existed to boot a Hono server; Start handlers can be called directly |
| Fonts/branding | *(superseded at checkpoint 3: the brand fonts are ported, see 5d)* System font stack, neutral wordmark | avoids shipping the source's OFL font files and brand assets |

**Queue: pg-boss over graphile-worker.** Both are Postgres-only and fit. pg-boss wins on what this
worker actually does. It has **built-in cron scheduling** (approve-after-hold, payout batch
generation), so no second scheduler is needed. It has **per-job retry with exponential backoff
and dead-lettering** (outbound webhook delivery). Its **singleton/throttle keys** give
idempotent enqueueing from the thin webhook/click routes. It is a single pure-JS dependency that
manages its own schema and works with any SQL client, so it sits next to Drizzle without a second
migration system that must run before the app. graphile-worker's LISTEN/NOTIFY latency and
higher throughput don't matter for a workload measured in jobs per minute. Its cron
(`crontab` file) and task-file conventions add more moving parts than they save here.

## 3. Target domain model *(proposed, pending Q1/Q4/Q5/Q6)*

| Source entity | Target | Notes |
|---|---|---|
| `organizations`, `members` | `settings` (singleton) + `users.role` ∈ `owner`/`admin`/`partner` | single-tenant (Q1) |
| `products`, `product_offerings` | dropped. A program can optionally restrict to a list of Stripe Product ids. | Q1/Q6 |
| `programs`, `program_offerings` | `programs`: commission type `percent`\|`flat`, value, duration `one_time`\|`months:N`\|`lifetime`, `hold_days`, `attribution_window_days`, optional eligible Stripe products, status `active`/`archived` | adds flat (brief); coupon/discount fields dropped (Q3) |
| `partner_profiles`, `product_memberships`, `program_participations`, `partner_channels` | `partners` (status `pending`/`approved`/`rejected`/`suspended`, `program_id`, `external_id`, contact) + `partner_overrides` (per-partner commission overrides) | brief: per-partner overrides |
| `promotion_assets`, `links` | `partner_codes` (`?via=` codes and optional mapped Stripe promotion codes, Q3) + `links` (short-link slugs on `TRACKING_DOMAIN`) | |
| Analytics Engine clicks | `clicks` (server-issued random id, partner, code, landing URL, referrer, country, UA class, **hashed IP**, created_at) | id doubles as the attribution reference |
| `customer_purchases` | `referrals` (attributed customer: `stripe_customer_id`, partner, click id, source `checkout`\|`signup`\|`promo_code`, attributed_at) + `stripe_subscriptions` link for renewals | renewals keyed on customer, not cookie (principle 4) |
| `commissions` (mutable) | `commission_entries`: **append-only**. Amount, partner and currency are immutable. Kind `earning`\|`reversal`. State `pending`→`approved`→`paid`\|`void` moves forward only, with timestamps; every transition is also written to `commission_entry_events`. | Q4/Q5 |
| `stripe_webhook_events` | `stripe_events` (UNIQUE `event_id`, type, status, minimized payload, processed_at) | brief principle 3 |
| `payouts`, `payout_commissions` | `payout_batches` → `payouts` (per partner + currency) → `payout_items` (entry ids); `method` = adapter name | brief principle 2 |
| — | `webhook_endpoints`, `webhook_deliveries` | new (brief) |
| `system_events` | `audit_events` | keep, renamed |
| `monthly_statements`, `statement_commissions`, `partner_payout_accounts`, `abandoned_checkouts` | dropped | platform / Wise / not in brief (Q11) |

Attribution flow (target):

1. `https://saas.example/?via=CODE`. The snippet POSTs `/api/track/click` (rate limited, thin
   insert, returns `click_id`) and stores it in a first-party cookie on the registrable domain.
2. Optional short link `https://TRACKING_DOMAIN/<slug>` records the click and 302s with
   `?via=CODE&br_click=<id>`.
3. At signup/checkout the SaaS backend (SDK / better-auth plugin) writes `click_id` into Stripe
   (`client_reference_id` and/or `customer.metadata.br_click_id`). It can also call
   `POST /api/v1/referrals` to attribute the customer immediately.
4. The webhook resolves the click (server-issued, stored, so no HMAC token is needed). It checks
   `attribution_window_days` against the click timestamp server-side and creates or updates the
   `referral` for the Stripe customer. Later invoices for that customer attribute from the referral
   row with no cookie.

The source's signed `lym_ref` token (ADR 0010) existed because the reference had to be
verifiable without a DB lookup at the edge. Server-issued ids recorded in Postgres give the same
anti-relabeling guarantee, because the click time is ours, not the client's.

## 4. Source → target table

Actions: **keep** (port with only mechanical/branding changes), **rewrite** (same intent, new
code), **drop** (not needed), **move-to-platform** (belongs to the private hosted network).
Risk: L/M/H = likelihood of behavioral regressions or leakage.

### Domain logic

| Source path | Target path | Action | Risk | Open questions |
|---|---|---|---|---|
| `packages/billing/src/domain/commission/commission.ts` (`calculateCommission`, `calculateCommissionFromOfferings`, `advancePendingCommission`, `summarizePayoutCommissions`) | `packages/core/src/commission/` | keep (calc, hold) + rewrite (refund handling → reversal entries; add flat; payout summary over `approved` not `funded`) | M | Q4, Q6 |
| `packages/billing/src/domain/revenue/commission-duration.ts` | `packages/core/src/rules/duration.ts` | keep | L | — |
| `packages/billing/src/domain/revenue/revenue.ts` (`calculateCommissionableRevenue`, `classifyStripeRevenueEvent`) | `packages/core/src/revenue.ts` | keep + extend (subscription.updated/deleted, dispute.created); drop `planRevenueEventBackfill`, `filterVisitFromClick` (→ tracking) | M | — |
| `packages/billing/src/domain/programs/programs.ts` | `packages/core/src/programs.ts` | rewrite (coupon locks, scheduled/publication gating dropped) | M | Q6 |
| `packages/billing/src/domain/eligibility/eligibility.ts` | — | move-to-platform | L | — |
| `packages/billing/src/domain/statements/statements.ts` | — | move-to-platform | L | — |
| `packages/attribution/src/token.ts` | — | drop (replaced by server-issued click ids, §3) | M | — |
| `apps/api/src/services/attribution-service.ts`, `conversion-service.ts`, `conversion-sold-items.ts`, `stripe/webhook-invoice.ts`, `stripe/webhooks-connected.ts`, `stripe/stripe-payload.ts` | `packages/core/src/attribution/` (pure decisions) + `apps/app/src/server/stripe/` (normalize Stripe objects → core inputs, persistence) | rewrite | **H** (heart of the money logic) | Q3, Q4 |
| `apps/api/src/services/commission-service.ts`, `partner-commissions-service.ts`, `partner-conversions-service.ts` | `apps/app/src/server/services/` | rewrite (queries over the new ledger) | M | — |
| `apps/api/src/services/payout-service.ts`, `payout-claims.ts` (manual path, claim logic) | `packages/core/src/payouts/` + `apps/worker/src/jobs/payout-batch.ts` + adapters `manual` (CSV), `webhook` (`payout.confirmed`) | rewrite; Wise path dropped | M | Q13 |
| `apps/api/src/services/link-service.ts`, `link-cache-service.ts` | `apps/app/src/server/tracking/` | rewrite (no KV; DB lookup with in-process LRU) | L | — |
| `apps/api/src/services/program-service.ts`, `program-participation-service.ts`, `promotion-asset-cascade-service.ts`, `promotion-code-sync-service.ts` | `apps/app/src/server/services/programs.ts`, `partners.ts` | rewrite (much smaller: no coupons/cascades) | M | Q3, Q6 |
| `apps/api/src/services/product-service.ts`, `product-memberships-service.ts`, `partner-product-*`, `partner-products-summary-service.ts` | partly `partners.ts` (approval flow) | rewrite / drop | L | Q1, Q2 |
| `apps/api/src/services/*analytics*`, `load-windowed-overview.ts`, `recent-window.ts`, `analytics-shared.ts`, `packages/analytics/*` | `packages/core/src/analytics/` (`AnalyticsStore` interface, event contracts) + `apps/app/src/server/analytics/postgres-store.ts` | rewrite | M | — |
| `apps/api/src/services/monthly-statement-service.ts`, `exchange-rate-service.ts`, `abandoned-checkout-service.ts`, `admin-service.ts`, `admin-analytics-service.ts` | — | move-to-platform (statements, admin) / drop (FX, abandoned) | L | Q11 |
| `apps/api/src/services/system-event-service.ts`, `system-event-types.ts`, `notifications/*` | `apps/app/src/server/audit.ts` | rewrite (audit log; email notifications optional) | L | Q8 |
| `apps/api/src/services/wise/*`, `packages/billing/src/wise/*` | — | drop now; future optional payout adapter | L | Q13 |
| `packages/billing/src/stripe/settlement/*`, `services/stripe/webhooks-settlement.ts` | — | move-to-platform | L | — |
| `packages/billing/src/stripe/{client,errors,webhooks,invoices,catalog}` | `apps/app/src/server/stripe/` | keep/adapt (env key, no per-org decryption) | M | — |
| `packages/billing/src/stripe/promotion-codes/*`, `apps/redirect/src/promotion-code.ts`, `ref.js#getPromotionCode` | — or read-only code mapping | drop / rewrite | M | Q3 |
| `apps/api/src/services/stripe/connect-restricted-key.ts`, `connect-access.ts`, `webhook-claim.ts` | `apps/app/src/server/stripe/health.ts` (permission probe for the setup page), `stripe/ingest.ts` (claim via UNIQUE insert) | rewrite (key from env; probes keep the "read-only call proves permission" approach) | M | — |

### Data layer

| Source path | Target path | Action | Risk | Open questions |
|---|---|---|---|---|
| `packages/db/src/schema/*` | `apps/app/src/server/db/schema/*` (shared with the worker, see note below) | rewrite per §3 | M | Q1, Q5 |
| `packages/db/src/migrations/*` (0000–0019) | `.../db/migrations/0000_init.sql` (drizzle-kit generated) | drop history, regenerate | L | — |
| `packages/db/src/client.ts`, `resolve-database-url.ts` (Neon/Hyperdrive) | `.../db/client.ts` (postgres.js only) | rewrite | L | — |
| `packages/db/scripts/migrate.ts`, `migrate-lib.ts`, `check-migrations.mjs` | `drizzle-orm/postgres-js/migrator` in a `migrate` command run at container start | rewrite | L | — |
| `packages/shared/src/{ids,errors,dates,urls,concurrency}.ts` | `packages/core/src/shared/` | keep (rename id prefixes) | L | — |
| `packages/shared/src/crypto.ts` (AES-GCM for stored keys) | — | drop (secrets only from env) | L | — |
| `packages/shared/src/constants.ts` | `packages/core/src/defaults.ts` | rewrite (no platform fee, no settlement currencies) | L | Q16 |
| `packages/validators/src/*` | `packages/core/src/schemas/` (zod, pinned) | keep subset / rewrite | L | — |
| `packages/cache/*` (KV, Redis, link/public caches) | — | drop | L | — |
| `packages/cache/src/rate-limit.ts` | `apps/app/src/server/rate-limit.ts` (Postgres fixed window, `UNLOGGED` table) | rewrite | M | — |

Note: the brief's layout has no `packages/db`. The Drizzle schema lives in `apps/app/src/server/db`
and `apps/worker` imports it through a `#db` subpath export of the app workspace. *Alternative:*
add `packages/db`. That is a small layout deviation; I'll take whichever you prefer at the
checkpoint. Default: subpath export, no new package.

### Apps and UI

| Source path | Target path | Action | Risk | Open questions |
|---|---|---|---|---|
| `apps/api/src/index.ts`, `middleware/*`, `response.ts`, `pagination.ts`, `params.ts` (Hono) | `apps/app/src/routes/api/v1/**` server routes + `apps/app/src/server/http/*` helpers | rewrite | M | — |
| `apps/api/src/routes/webhooks.ts` `/stripe/merchant/:token` | `apps/app/src/routes/api/stripe/webhook.ts` (single endpoint, `STRIPE_WEBHOOK_SECRET`) | rewrite | **H** | — |
| `apps/api/src/routes/webhooks.ts` `/stripe-platform`, `/wise` | — | move-to-platform / drop | L | — |
| `apps/api/src/routes/{organizations,products,programs,links,conversions,commissions,program-participations,product-memberships}.ts` | `apps/app/src/routes/api/v1/admin/**` (owner/admin API) | rewrite | M | Q1 |
| `apps/api/src/routes/partner-*.ts` | `apps/app/src/routes/api/v1/partner/**` | rewrite | M | — |
| `apps/api/src/routes/{admin,admin-partner-payouts,public-products,exchange-rates,monthly-statements}.ts` | owner payouts → `api/v1/admin/payouts`; rest → platform / drop | split | L | — |
| `apps/api/src/routes/auth.ts`, `services/identity.ts`, `auth-service.ts`, `authorization.ts`, `packages/auth/*` | `apps/app/src/server/auth/*` + `routes/api/auth/$.ts` | rewrite (no bootstrap email, no cross-subdomain cookie hack, no shared API secret) | M | Q8 |
| `apps/api/src/scheduled/jobs/advance-commissions.ts` | `apps/worker/src/jobs/approve-after-hold.ts` | keep/adapt | L | — |
| `apps/api/src/scheduled/jobs/advance-programs.ts` | `apps/worker/src/jobs/program-sweep.ts` (end-date archive only) | rewrite | L | Q6 |
| `apps/api/src/scheduled/jobs/run-payouts.ts` | `apps/worker/src/jobs/payout-batch.ts` | rewrite | M | — |
| `apps/api/src/scheduled/jobs/{reconcile-stuck-payouts,detect-payment-defaults}.ts` | — | drop / move-to-platform | L | — |
| `apps/redirect/src/*` | `apps/app/src/server/tracking/redirect.ts` (Host = `TRACKING_DOMAIN`) | rewrite; keep bot detection, fallback/ended pages | M | — |
| `apps/script/public/v1/ref.js` | `packages/sdk/src/browser/snippet.ts` → built to `apps/app/public/v1/br.js` | rewrite (`?via=`, click POST, registrable-domain cookie, `getClickId()`) | M | — |
| — | `packages/sdk/src/server/` (Stripe helpers: `withReferral(checkoutParams)`, `attachCustomerReferral()`), `packages/sdk/src/better-auth/` plugin | new per brief (no source equivalent, D6) | M | Q9 |
| `apps/web/src/routes/partner/**`, `features/partner/**` | `apps/app/src/routes/portal/**`, `features/portal/**` | keep/adapt (drop product switcher, Wise payout-account form, eligibility banners) | M | — |
| `apps/web/src/routes/organization/$organizationId/**`, `features/organization/**` | `apps/app/src/routes/admin/**`, `features/admin/**` | keep/adapt (flatten org scope; Stripe page becomes a read-only health/setup view; monthly-statements dropped) | M | Q1 |
| `apps/web/src/routes/admin/**`, `features/admin/**` (platform admin: verifications, organizations, products, settlements, users/grant-admin, wise-test-transfer, system-events, analytics) | `partner-payouts` → owner payouts UI; `system-events` → audit log; rest → — | move-to-platform (most) | L | — |
| `apps/web/src/components/**`, `components/ui/**` (shadcn), `hooks/**`, `lib/**` (minus wise/channel/join-intent) | `apps/app/src/components/**` etc. | keep (rebrand, drop `logo.tsx`, `role-accent` per-brand bits) | L | — |
| `apps/web/src/api/**` (Hono client, query/mutation helpers) | `apps/app/src/api/**` over server functions / `fetch` | rewrite | M | — |
| `apps/web/src/i18n/**` (en, zh) | `apps/app/src/i18n/**` | keep (scrub brand strings, delete removed features' keys) | L | Q14 |
| `apps/web/src/server/api-upstream.server.ts`, `config.server.ts`, `cloudflare-env.d.ts`, `wrangler.jsonc`, `vite.config.ts` | `apps/app/vite.config.ts` (nitro) | rewrite / drop | L | — |
| `apps/web/public/*`, `logo.svg`, `apps/*/public/{logo,icon}.svg`, fonts | new neutral assets | drop | L | — |
| `apps/home/**` (marketing, pricing, changelog, legal, docs, discover, public product/program pages, brand kit) | public join page only → `apps/app/src/routes/join/$programSlug.tsx`; rest → — | drop / move-to-platform (discover/marketplace) | L | Q10 |

### Tests

| Source path | Target path | Action | Risk | Open questions |
|---|---|---|---|---|
| `packages/billing/test/{commission-calculator,commission-duration,stripe-webhook,stripe-errors,invoice-payment-intent,program-lifecycle}.test.ts` | `packages/core/test/**` | keep/adapt (written **before** porting code, Phase 3) | L | — |
| `packages/billing/test/{monthly-statement-*,settlement-invoice,wise,promotion-codes,mvp-user-stories}.test.ts` | — | drop / move-to-platform | L | — |
| `packages/analytics/test/*` | `packages/core/test/analytics.*` + app Postgres-store tests | rewrite | L | — |
| `packages/validators/test/*`, `packages/attribution/test/*` | core schema tests / — | keep subset / drop | L | — |
| `packages/db/test/*` | `apps/app/test/db/*` (migrations apply, constraints: unique Stripe event id, ledger immutability) | rewrite | L | — |
| `apps/api/test/*` | `apps/app/test/**` for kept services | rewrite subset (stripe-payload, checkout-session, webhook-claim, payout-service, link-cache) | M | — |
| `apps/redirect/test/*` | `apps/app/test/tracking/*` | rewrite (no workers pool) | L | — |
| `tests/api/*.spec.ts` (35 Playwright API specs) | `apps/app/test/e2e/*.test.ts` (Vitest, in-process handlers) | rewrite the subset matching the kept features: stripe-webhook-flow, refund-flow, partner-commission-flow, commission-status-cron-advance, payout-run-cron, full-api-flow, user-role, organization-authorization → **plus the acceptance E2E** | M | — |
| `tests/fixtures/stripe.ts` (signed test payloads), `tests/helpers/*` | `apps/app/test/fixtures/stripe/*` | keep/adapt (scrub names; `example.com` only) | L | — |
| `tests/fixtures/{organizations,partners,users}.ts` | `apps/app/test/fixtures/*` | rewrite with fictional data | L | — |

### Docs, tooling, ops

| Source path | Target path | Action | Risk | Open questions |
|---|---|---|---|---|
| `CONTEXT.md` (glossary) | `docs/product/glossary.md` | rewrite (keep instance-relevant terms; drop platform-fee/settlement/eligibility) | L | Q12 |
| `MVP.md` + (missing) user stories | `docs/product/user-stories.md` (Partner → portal, Company → owner) | rewrite | M | Q12 |
| `docs/architecture.md` | `docs/ARCHITECTURE.md` | rewrite | L | — |
| `docs/adr/0001,0006,0008,0013` | `docs/decisions/` (rewritten, unbranded) | keep (intent) | L | — |
| `docs/adr/0002,0003,0004,0005,0007,0009–0012` | — | drop (superseded or platform money flow); 0005 recorded as a reversed decision if Q4 goes that way | L | Q4 |
| `docs/stripe-restricted-key-setup.md` | `docs/guides/stripe-setup.md` | rewrite (read-only permission list, webhook events) | L | Q3 |
| `docs/brand-get-started.md` | `docs/guides/getting-started.md`, `docs/guides/tracking-and-domains.md` | rewrite | L | — |
| `docs/known-issues.md`, `docs/integration-testing.md` | `CONTRIBUTING.md` (testing section) | rewrite | L | — |
| `deploy.md`, `docs/deployment.md`, `scripts/{deploy-cf.sh,check-cf-config.mjs,production-ready-check.mjs,local-scheduled-trigger.sh,wise-sandbox-advance-transfer.mjs,lib/jsonc.mjs}` | README quickstart + `docker-compose.yml` | drop | L | — |
| `podwise.md` | — | drop (another private product's internal doc) | L | — |
| `.github/workflows/ci.yml` | `.github/workflows/ci.yml` | rewrite (typecheck, lint, test with Postgres service, build, docker build, brand grep, gitleaks action) | L | — |
| `eslint.config.js`, `prettier.config.js`, `packages/config/**`, `turbo.json`, `vitest.workspace.ts`, `playwright.api.config.ts` | `biome.json`, `vitest.workspace.ts` | rewrite | L | — |
| `.env.example`, `apps/web/.env.example` | `.env.example` | rewrite | L | — |
| `pnpm-lock.yaml` | fresh lockfile | drop | L | — |

## 5a. Decisions taken at CHECKPOINT 1 (owner, 2026-11-22)

These override the recommendations in §5 and, where noted, the original brief.

| # | Decision | Effect on this plan |
|---|---|---|
| Q1 | **Single business per instance.** | As recommended: no organizations/products tenancy. |
| Q3 | **The restricted key may have broader permissions** (self-hosted, so the owner trusts their own instance). | *Overrides brief principle 3 ("read-only key").* Keep the source's coupon-first attribution: on partner approval the instance creates the Program Coupon and a per-partner Promotion Code in the owner's Stripe account (Coupons + Promotion codes: **Write**). Everything else stays Read. Programs keep discount terms (discount %, coupon duration). The browser SDK keeps `getPromotionCode()`. The setup page probes permissions and degrades to link-only attribution if Write is missing. |
| Q4 | **No refund handling once a commission is approved.** | *Overrides brief principle 6 for post-approval refunds.* Keeps source ADR 0005: refunds and chargebacks affect only **pending** earnings, through a reversing entry. After approval they are recorded in the audit log only. |
| Q5 | **Forward-only state.** | As recommended. |
| Q6 | Program model as recommended, **plus importing Stripe Products/Prices**. | Add a `stripe_products` / `stripe_prices` catalog imported from the owner's account (Products + Prices: Read). Programs select eligible Stripe products from it (the source's Product Offering idea, kept). |
| Q8 | **Sign-in: email and Google only** (better-auth inside better-rewards). | Google optional via env. The email method is still open (Q19). |
| Q9 | **No better-auth plugin in this migration** (later phase). | `packages/sdk` = browser snippet + server-side Stripe helpers only. |
| Q10 | **Marketing site and all platform/marketplace parts go to betterrewards.network** (commercial). | `apps/home` and everything marked move-to-platform are not ported here. |
| Q12 | **Write user stories from the tests.** | `docs/product/user-stories.md` is derived from the source test suite. |
| others | Q2, Q7, Q11, Q13–Q18 accepted as recommended. | Q17 follows Q4: disputes reverse pending earnings only. |

Additional implementation decision: **node-postgres (`pg`) instead of `postgres.js`.** pg-boss
requires `pg`, so using it for Drizzle too keeps a single Postgres driver.

## 5c. Decisions taken at CHECKPOINT 2 (owner, 2026-11-22)

| # | Decision | Effect |
|---|---|---|
| Q19 | **Email is required. Sign-in is by better-auth magic link only, sent with Nodemailer over SMTP.** Google is optional. | `SMTP_HOST`, `EMAIL_FROM` required; `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` optional. *Adjusts the acceptance criterion:* a working instance needs Postgres + Stripe keys **+ SMTP**. For local use, compose has an opt-in `dev-mail` profile (Mailpit). No email + password sign-up. |
| Q20 | **Nitro not pinned exactly** (stable is imminent). | `nitro: ^3.0.261103-rc`. TanStack Start and Router stay exactly pinned. |
| Q21 | **TypeScript 7, oxlint and oxfmt.** | `typescript@7.0.2` (native `tsc`). Biome removed. `oxlint --type-aware` (with `oxlint-tsgolint`) plus `oxfmt --check` in `pnpm lint`. The §2 lint/format row is superseded. |

## 5b. Open questions for CHECKPOINT 2 (answered, see 5c)

| # | Question | Recommendation |
|---|---|---|
| Q19 | **Which "email" sign-in?** Magic link (the source's method) needs an outgoing mail server, but `docker compose up` must work with Postgres + Stripe keys only. Email + password works without mail. | Email + password as the default (better-auth built-in). If `SMTP_URL` is set, also enable magic links and password reset. Google when its keys are set. The first account created on an empty instance becomes the owner. |
| Q20 | **Nitro is still a release candidate** (`nitro@3.0.261103-rc`). TanStack's hosting docs use it for Node/Docker. | Keep it, pinned exactly. The alternative is a hand-written `srvx` server around Start's fetch handler, and that is worth doing only if Nitro causes trouble. |
| Q21 | **TypeScript 7 (native) is `latest` on npm.** | Stay on TypeScript 5.9.3 for now (tooling compatibility). Revisit after the migration. |

## 5. Open questions (answered at CHECKPOINT 1, kept for the record)

Each has a recommendation. If you agree with all of them, "go with the recommendations" is
enough.

| # | Question | Recommendation |
|---|---|---|
| Q1 | **Tenancy.** The source is multi-tenant (organizations → products → programs). Should an instance be single-business? | Yes: one instance = one SaaS business = one Stripe account. Drop organizations/products. Keep a team (`owner`/`admin` users). Programs may restrict to some Stripe Products. |
| Q2 | **Partner onboarding.** The source has platform-reviewed Partner Eligibility (channel review), then per-product Company approval. | Partner signs up through a public program join page → `pending` → owner approves (setting: auto-approve). Channel review → platform. |
| Q3 | **Promo-code attribution vs read-only key.** The source's primary attribution path *creates* Stripe coupons/promotion codes, which needs **write** permission. The brief mandates a read-only key. | Read-only key only. Link/click attribution is primary. Optional "promo-code attribution": the owner creates the promotion code in Stripe and maps it to a partner in the instance. The webhook reads `discounts[].promotion_code` (read-only), and a code beats a click, like the source. No automatic code minting. |
| Q4 | **Refunds/chargebacks after approval.** Source ADR 0005 freezes a commission once it leaves `pending` (refunds later are ignored). The brief says refunds and chargebacks create reversing entries. | Always create a reversing entry. If the original is not yet paid, the reversal is netted in the next payout batch. If it is already paid, the negative balance carries into the partner's next payout (never below zero per batch). This flips ADR 0005, and the docs will say so. |
| Q5 | **"Append-only with states"**: the amount is immutable, but the state still moves pending→approved→paid\|void. | Entry rows are immutable except a forward-only `state` (+ timestamps), guarded in core code and a DB trigger. Every transition is also appended to `commission_entry_events`. Corrections are new entries, never edits. |
| Q6 | **Program model.** The source has Programs with lifecycle (draft/scheduled/active/suspended/ended), coupon terms and per-offering rate/duration overrides. | Keep Programs as named rule sets (one default). Rule = percent\|flat + duration + hold days + window + optional Stripe product filter. Status active/archived (+ optional end date). Partner belongs to one program, with per-partner overrides. Drop per-offering overrides and coupon terms. |
| Q7 | **Click persistence / Safari.** The source cookie lives 30 days (capped at 7 by Safari ITP for script-set cookies). | Snippet cookie default 7 days. Attribution is persisted into Stripe at signup/checkout (principle 4), so the cookie only has to survive landing → signup. Documented in the tracking guide. |
| Q8 | **Auth without an email provider.** The source signs in with magic link (Resend) or Google only, and "Postgres + Stripe keys only" means no email provider. | better-auth email+password by default. Optional SMTP (`SMTP_URL`) enables magic links and password reset. Optional Google. Resend is dropped. First owner is created via `pnpm cli create-owner` or the first sign-up when no owner exists. |
| Q9 | **better-auth plugin scope (packages/sdk).** No source equivalent exists (D6). | Server plugin for the *SaaS's own* better-auth. On user creation it reads the click cookie from the request and calls the instance `POST /api/v1/referrals` (instance API key) to attribute the signup. It exposes `getReferralForCheckout()` for `client_reference_id`/metadata. Plus framework-agnostic Stripe helpers. |
| Q10 | **apps/home** (marketing, pricing, discover marketplace, public product pages). | Drop. Port only a minimal public "join program" page into apps/app. Discover/marketplace → platform. |
| Q11 | Abandoned checkouts, exchange-rate service, monthly statements for the owner? | Drop all three (not in brief). The owner sees payout batches instead of statements. |
| Q12 | **MVP user stories.** The numbered stories (Company 1-34, Partner 1-21, Admin 1-30) referenced by tests are **not in the repo or its history**. | If you have that doc, share it and I'll convert it. Otherwise I'll write `docs/product/user-stories.md` from the glossary + tests, scoped to Partner and Owner. |
| Q13 | Wise adapter. | Don't port now. Define the `PayoutAdapter` interface (manual CSV + signed webhook ship). Wise/Stripe Connect/PayPal stay future optional adapters. |
| Q14 | i18n: the source has en + zh. | Keep both (use-intl), scrubbed. |
| Q15 | DB package placement (see §4 Data layer note). | Schema in `apps/app`, exported to the worker via subpath. No `packages/db`. |
| Q16 | **Currencies.** The source restricts settlement to USD/CNY and requires a USD offering. | Commission in the charge's currency, no FX. Payout batches group per partner per currency. A min-payout threshold per currency is set in settings. |
| Q17 | **Subscription events.** Brief requires `customer.subscription.updated/deleted`. The source ignores them. | Record status on the referral. `deleted` stops future recurring earnings (no reversal of past ones). `updated` is stored only (renewal earnings still come from `invoice.paid`). `charge.dispute.created` → reversal entry (as a chargeback). |
| Q18 | Program "end date" vs partner "suspended": should suspended partners still earn renewals from already-attributed customers? | Yes, matching the source's rule ("suspension stops new attribution, not existing renewals"). Rejected/removed partners stop earning. |

## 6. Phase plan and checkpoints

| Phase | Output | Commit(s) |
|---|---|---|
| 0 | `docs/migration/INVENTORY.md` | `docs(migration): add source inventory` |
| 1 | this file → **CHECKPOINT 1** | `docs(migration): add migration plan` |
| 2 | workspace, tsconfig, Biome, docker-compose (app, worker, postgres, optional caddy), `.env.example`, CI → **CHECKPOINT 2** | `chore: scaffold monorepo` … |
| 3 | `packages/core` tests first, then implementation; Drizzle schema + `0000_init` | `test(core): …`, `feat(core): …`, `feat(db): …` |
| 4 | Stripe webhook, click/redirect routes, SDK (snippet, server helpers, better-auth plugin), partner portal, admin UI, seed | several |
| 5 | worker: approve-after-hold, payout batches (CSV + webhook adapter), webhook delivery retries | several |
| 6 | README, ARCHITECTURE, SECURITY, CONTRIBUTING, guides | `docs: …` |
| 7 | brand grep gate, secret scan, fixture review, acceptance E2E green → **CHECKPOINT 3** | `chore: scrub and verify` |

## 5d. Decisions taken at CHECKPOINT 3 (owner, 2026-11-22)

| Topic | Decision | Effect |
|---|---|---|
| Dashboard design | **Keep the predecessor's dashboard color palettes.** | Ported to `apps/app/src/styles/app.css`: cream/ink/cobalt light palette with sun-orange focus ring, ink dark palette, cobalt halftone sidebar, 5-color chart palette, success/sun/peach tokens, 1rem radius; light/dark/system toggle; sign-in and join pages pinned to light. Brand fonts were not copied (system fonts). |
| Webhook payouts | **Manual payouts only.** | The webhook payout adapter is removed. Marking a payout paid sends `payout.confirmed` as a notification (with reference and paid_at); delivery results never change payout state. Migrations regenerated (unreleased). |
| `OWNER_EMAIL` | **Replaced by a `create-owner <email> [--replace]` command run after deploying.** | `OWNER_EMAIL` removed. New accounts are always partners; the command pre-creates (or promotes) the owner account and refuses a second owner without `--replace`. The login page explains the command while no owner exists. |
| Fonts | **Bring over the predecessor's dashboard fonts.** | Gloock (headings), Archivo (text), IBM Plex Mono (code) self-hosted in `apps/app/public/fonts` with unicode-range subsets and metric-matched fallbacks. All SIL OFL 1.1: the official OFL texts (from the fonts' upstream repositories) are shipped next to the files; copyright lines were checked against the fonts' name tables. |
| License | **MIT.** | `LICENSE` added (copyright "The better-rewards authors"); `license: MIT` in every package. |

## 7. Verification report (Phase 7, CHECKPOINT 3)

Source `modern` @ `16debc4`. Target history: fresh, 18 local commits, nothing pushed.

### Acceptance criteria

| Criterion | Status | Evidence |
|---|---|---|
| `docker compose up` works with Postgres + Stripe keys only | **Met, with SMTP** (decision Q19: sign-in is by magic link). No Cloudflare, Neon, Tinybird or Svix. | Full stack run: `migrate` exits 0, app healthy, worker running; a click, a signed `checkout.session.completed` (200) and a forged one (400) went through; the worker attributed the customer and cleared the payload. |
| E2E with signed Stripe test-mode fixtures: click → signup attribution → invoice.paid → pending → approved after hold → refund reversal → CSV payout → mark paid | **Met** | `apps/app/test/e2e/acceptance.test.ts`. Per Q4 the reversal is exercised on a pending renewal; a refund after approval is shown to change nothing. Also covers redelivery, a bad signature, and out-of-order refunds. |
| Typecheck, lint, tests pass in CI | **Met locally**; CI not run (no remote) | `pnpm typecheck`, `pnpm lint` (oxlint type-aware, oxfmt, brand check), `pnpm test` = 111 tests with Postgres, `pnpm build`, `docker build`. |
| No "LYM"/"lym.sh" outside docs/migration | **Met** | `scripts/check-brand.mjs` (in `pnpm lint` and CI); also no other source names, personal emails, Cloudflare/Wise ids. |
| Secret scan clean | **Met** | gitleaks v8.28.0: history (all commits) and working tree, no leaks. In CI as its own job. |
| No customer data in fixtures | **Met** | Only `example.com` addresses and made-up Stripe ids; seed data is fictional. |
| No LICENSE file; README TODO | **Superseded**: MIT chosen at checkpoint 3, `LICENSE` added. | SECURITY.md still has a TODO for the security contact. |

### Bugs found by verification

- Empty boolean env values from compose made the app return 500 (fixed, tested).
- Refunds arriving before their payment were dropped (fixed: retried for referred customers, tested).
- The brand check silently passed on macOS (`\b` unsupported by `git grep -E`; fixed, verified with a planted match).

### Open questions for CHECKPOINT 3

1. ~~`OWNER_EMAIL`~~: decided, `create-owner` command (5d).
2. ~~Webhook payout adapter semantics~~: decided, manual payouts only (5d).
3. **UI port depth:** the shadcn primitives, status tones and table patterns were ported. The
   pages were rewritten for the single-business model, because the predecessor's pages were tied
   to organizations, products, settlements and Wise. The theme is now neutral. Do you want more of
   the predecessor's dashboard design (sidebar, charts with recharts, detail sheets) ported?
4. **Security contact** for SECURITY.md. (License decided: MIT.)
5. **Not ported, as decided:** Wise payouts (Q13), the better-auth plugin (Q9), the marketing site
   and marketplace (Q10). Abandoned checkouts and FX were dropped (Q11).

### Notes

- Local Docker on this machine prompts the macOS keychain when pulling images; the verification
  used an anonymous Docker config. Your own `docker compose up` is unaffected.
- `pnpm-workspace.yaml` excludes `oxlint-tsgolint@7.0.2008` from pnpm's minimum release age (it
  was published days ago) and denies esbuild's install script (prebuilt binaries are used).

## 8. Feature gap closure (2026-11-23)

A comparison with the predecessor found gaps; all were closed in this repository and in
betterrewards.network.

- **Closed programs:** archiving or an end date stops new attribution, links, codes and members.
  A sweep (`PROGRAM_SWEEP_CRON`) closes ended programs and keeps Stripe codes in step. Partners
  are emailed. Restoring reopens the program and its codes.
- **Stripe:** a program's coupon applies only to its products.
- **Partners:** browse and join other open programs, choose a code with a live availability
  check, analytics by range, program and source, a get-started checklist.
- **Owners:** analytics with breakdowns, conversions with sold items, audit log, checklist,
  rejection email, the applicant's requested code during review.

Unchanged by decision: attribution stays per customer; per-product rates, draft and scheduled
program states and abandoned checkouts are not ported. Every approved partner can see all open
programs in the portal (owner's decision, 2026-11-23).

## 9. Journey review fixes (2026-11-23)

A walkthrough as a partner and as a product owner, on a fresh instance, led to these changes.

- **Owner:** tracking install with a live check, company branding, partner agreement, readable
  join links, invitations, rejection reasons, amounts in normal units, payout preview and day,
  mark all paid, statements with legal name and tax ID.
- **Partner:** full terms on the join page, a way forward for accounts with no program, link
  builder with channels and QR codes, emails for sales and approvals, balance and next payout
  date, failed-payout notices, account export, leaving a program, account deletion.
- **Money:** self-referrals earn nothing; partners without a payout method stay out of batches.
- **Decision:** partners do not request withdrawals. The owner pays in batches and the portal
  says when (owner, 2026-11-23).

