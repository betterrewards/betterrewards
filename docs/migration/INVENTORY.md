# Source inventory (Phase 0)

Read-only inventory of the private predecessor project ("LYM") that better-rewards is migrated
from. This file and `MIGRATION.md` are the only places the old name is allowed to appear.

| | |
|---|---|
| Source repo | private, local checkout only |
| Branch | `modern` |
| Commit | `16debc43e4d9019ff0a80040768e901be7eb54a8` (2026-11-21, "Merge branch 'chore/drop-next-leftovers' into modern") |
| Method | `git archive modern` exported to a scratch directory. No checkout, no history copied. |
| Size | 996 tracked files: ~95 schema/DB, ~140 API, ~330 dashboard, ~120 marketing site, ~110 tests |

## 1. What the source actually is

The brief's description of LYM is mostly right. The bigger finding is that **the business model
is a marketplace, not a self-hosted companion service**. Section 9 lists every difference from the
brief.

- **Multi-tenant SaaS marketplace.** Many *Companies* (`organizations`) each own *Products*,
  publish *Programs* (time-bound commission terms), and accept *Partners* who apply for a
  *Product Membership* and then self-join Programs.
- **The platform sits in the money flow.** Each month it issues a *Monthly Statement* to each
  Company (payable commissions + a 15% *Platform Fee*). It collects that through a Stripe invoice on
  the **platform's own** Stripe account ("Settlement Collection"), marks commissions *funded*, then
  pays Partners from the platform's own **Wise** balance (or "mark paid manually").
- **Attribution is coupon-first.** On join, the platform **creates a Stripe Coupon + Promotion Code
  in the Company's Stripe account**, so the restricted key needs *write* on Coupons/Promotion codes.
  Link attribution is a fallback: a redirect Worker appends an HMAC-signed `lym_ref` token
  (participation id + click time). The Company must relay it into Checkout Session `metadata`.
- **Platform-admin moderation** gates everything: Product Verification (ownership + revenue
  evidence), Partner Eligibility (channel review), settlement, payment default.

## 2. Modules

### Apps

| Path | Runtime | Role |
|---|---|---|
| `apps/web` | TanStack Start 1.169.5 / Router 1.170.46 / Vite 8, Cloudflare Workers (`@cloudflare/vite-plugin`) | Dashboard for all three roles. Client-rendered (`defaultSsr: false`). Proxies `/api/v1/*` and `/api/auth/*` to `apps/api` with the session cookie. Uses the Hono RPC client (`hc<AppType>`), TanStack Query, shadcn/radix, Tailwind 4, recharts, use-intl (en + zh, ~2.3k message lines). |
| `apps/home` | TanStack Start on Workers, SSR | Marketing site, pricing, changelog, legal pages, docs, a "discover" marketplace directory, public Product/Program pages, partner apply flow. Branded throughout. |
| `apps/api` | Hono on Workers + Cron Triggers | All business APIs (≈24 route modules, ≈48 services, `db-repository.ts` alone is 3,844 lines), the better-auth instance, Stripe and Wise webhooks, scheduled jobs. |
| `apps/redirect` | Plain Worker + KV + Analytics Engine | Short-link host. Resolves a cached link, writes a Click to Analytics Engine, signs `lym_ref`, 302s. Also serves `/.lym-api/promotion-code`. |
| `apps/script` | Workers static assets | `public/v1/ref.js`: captures `lym_ref` into a first-party cookie (max 30 days); exposes `getRef()` and `getPromotionCode()`. |

### Packages

| Path | Contents | Framework coupling |
|---|---|---|
| `packages/billing/src/domain` | **Pure** rules: commission calc (bps, per-offering overrides), commission duration (first_payment / fixed_months / lifetime), refund application, holding-period advance, revenue classification, program terms/publication, eligibility, statements | none (good port candidate) |
| `packages/billing/src/stripe` | Stripe SDK boundary: client, error mapping, webhook verify, catalog (products/prices), promotion codes, settlement invoices | `stripe` |
| `packages/billing/src/wise` | Wise API client: recipients, requirements, quotes, rates, transfers, webhooks (RSA-signed) | fetch |
| `packages/attribution` | `signAttributionRef` / `verifyAttributionRef` (compact HMAC token) | WebCrypto |
| `packages/analytics` | Click/conversion/identify event contracts; Analytics Engine writer + SQL query provider; stub provider | Cloudflare AE |
| `packages/auth` | better-auth factory (magic link, Google, bearer), session + API-key helpers, permissions | better-auth |
| `packages/cache` | KV/Redis-style cache, link cache, public-products cache, exchange-rate cache, fixed-window rate limit | Cloudflare KV |
| `packages/db` | Drizzle schema (25 files), 20 SQL migrations, migrator, Neon/Hyperdrive/postgres.js URL resolution | Neon, Hyperdrive |
| `packages/email` | Branded HTML layout + Resend sender | Resend |
| `packages/shared` | ids (`createEntityId` with prefixes), errors, dates, urls, constants/DEFAULTS, AES-GCM `encryptSecret` | none |
| `packages/validators` | zod request schemas | zod 3.25 |
| `packages/config` | shared ESLint / Prettier / tsconfig | — |

## 3. Database schema (Drizzle, Postgres)

Postgres via Drizzle ORM 0.45. Access is through the Neon HTTP driver *or* Cloudflare Hyperdrive *or*
postgres.js (`DB_ACCESS`). Migrations `0000_baseline` to `0019`, applied by a custom migrator.

| Table | Purpose | Notes |
|---|---|---|
| `users`, `sessions`, `accounts`, `verifications`, `rate_limits` | better-auth | `users.role` enum `user`/`admin` (platform admin) |
| `organizations` | Company tenant | encrypted restricted key (AES-GCM, AAD = org id), per-org webhook token + encrypted `whsec`, `stripe_webhook_verified`, `needs_reconnect` |
| `members` | Company membership | role `owner`/`admin`/`member` |
| `products` | promotable product | default commission bps (3000), holding days (15), verification evidence and review fields, public page slug |
| `product_offerings` | Stripe Price mirror | per Stripe price; currency, interval |
| `programs` | commission terms | `commission_bps` (percentage only), `commission_duration_kind` + months, `discount_bps`, coupon duration, `stripe_coupon_id`, status enum draft/scheduled/active/suspended/ended/archived, `settlement_lag_days` (= holding period) |
| `program_offerings` | Stripe Products a Program covers | optional per-offering bps and duration override |
| `partner_profiles` | Partner | `eligible` (platform review), `payouts_enabled` |
| `partner_channels` | Partner's promotion channels | URL + derived type |
| `product_memberships` | Partner ↔ Product application | pending/approved/rejected/disabled/withdrawn; **stores partner email + name** |
| `program_participations` | Partner joined a Program | suspended/ended timestamps |
| `promotion_assets` | coupon code / tracking link per participation | Stripe coupon + promotion code ids |
| `links` | short links | slug, destination, expiry |
| `customer_purchases` | attributed purchase | external customer/payment/session/subscription ids, trial status, `raw_event` jsonb (**full Stripe payload, may contain customer PII**) |
| `abandoned_checkouts` | expired attributed sessions | `raw_event` jsonb |
| `commissions` | commission **row, mutated in place** | status `pending/approved/funded/voided/paid`; amount reduced in place on refund; `is_renewal`; unique `(org, external_payment_id)` |
| `monthly_statements`, `statement_commissions` | settlement | platform fee, Stripe invoice, collected, payment default |
| `payouts`, `payout_commissions` | partner payouts | status draft/ready/processing/paid/failed/refunded, method `wise_transfer`/`manual`, Wise funding amount |
| `partner_payout_accounts` | Wise recipient | holder name, masked account, **address jsonb (PII)** |
| `stripe_webhook_events` | idempotency | PK `(scope, id)`; scope = org id or `platform` |
| `system_events` | audit/notification log | category `error`/`notification` |

## 4. Environment variables

Secrets are Wrangler secrets. Non-secret vars sit in `wrangler.jsonc` per environment
(local / staging / production).

| Variable | Used by | Secret | Target fate |
|---|---|---|---|
| `APP_URL`, `API_URL`, `HOME_URL`, `DASHBOARD_URL` | all | no | `APP_URL` only |
| `DATABASE_URL`, `TEST_DATABASE_URL`, `DB_ACCESS`, `HYPERDRIVE` | db | yes / no / binding | `DATABASE_URL` (+ test) only |
| `BETTER_AUTH_SECRET` | auth | yes | keep (rename `AUTH_SECRET`) |
| `API_AUTH_SECRET`, `LOCAL_DEV_AUTH_BYPASS`, `AUTH_RATE_LIMIT_DISABLED` | api auth/test | yes/no | drop shared secret and bypass; rate limit stays on |
| `GOOGLE_CLIENT_ID/SECRET` | auth | yes | optional |
| `RESEND_API_KEY`, `EMAIL_FROM`, `AUTH_EMAIL_FROM` | email | yes | optional, see open question Q8 |
| `STRIPE_SECRET_KEY` | platform Stripe (settlement) | yes | **rename**: instance uses `STRIPE_API_KEY` = owner's restricted key |
| `STRIPE_PLATFORM_WEBHOOK_SECRET` | settlement webhook | yes | `STRIPE_WEBHOOK_SECRET` (owner's endpoint) |
| `STRIPE_MERCHANT_KEY_ENCRYPTION_KEY` | encrypts per-org keys in DB | yes | drop (keys come from env) |
| `LINK_ATTRIBUTION_SECRET` | redirect + api | yes | drop or reuse as `AUTH_SECRET`-derived HMAC (see plan) |
| `TRACKING_LINK_HOSTNAME` | api, redirect | no | `TRACKING_DOMAIN` |
| `LINK_CACHE` (KV), `CLICKS` (AE) | redirect, api | binding | drop |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ANALYTICS_API_TOKEN`, `CLOUDFLARE_ANALYTICS_DATASET`, `CLOUDFLARE_KV_NAMESPACE_ID`, `ANALYTICS_PROVIDER` | analytics | yes/no | drop |
| `WISE_API_TOKEN`, `WISE_PROFILE_ID`, `WISE_ENVIRONMENT`, `WISE_SOURCE_CURRENCY`, `WISE_WEBHOOK_PUBLIC_KEY`, `WISE_SANDBOX_*`, `WISE_SIMULATION_WAIT_MS` | Wise | yes | drop from core; a future optional adapter |
| `STATUS_SWEEP_CRON`, `PAYMENT_DEFAULT_CRON`, `PAYOUT_RUN_CRON`, `COMMISSION_ADVANCE_CRON`, `PAYOUT_RECONCILE_CRON` | cron routing | no | worker schedules (env-overridable) |
| `VITE_*`, `CF_VITE_CONFIG`, `AI_SEARCH`, `STREAM`, `FLAGS`, `MEMORY`, `BLOG_SEARCH`, `WEBSEARCH`, `ARTIFACTS` | home/web build, CF bindings typed in `cloudflare-env.d.ts` | — | drop |

## 5. Third-party services

| Service | Use | Target |
|---|---|---|
| Cloudflare Workers, KV, Analytics Engine, Hyperdrive, Cron Triggers, Service Bindings, static assets | hosting, cache, clicks, DB pooling, jobs | **remove**: Node + Postgres + worker process |
| Neon | Postgres host (`@neondatabase/serverless`) | plain Postgres (`postgres.js`) |
| Stripe (Company account, restricted key) | revenue events, catalog, coupon/promo-code creation | keep: owner's own account, restricted key |
| Stripe (platform account) | Settlement Collection invoices | **remove**: move to platform |
| Wise | partner payouts from the platform balance | **remove from core**: possible optional adapter later |
| Resend | magic-link and notification email | optional (Q8) |
| Google OAuth | sign-in | optional |
| Tinybird / Svix / Stripe Connect | — | **not present** in `modern`. The schema migration history shows Connect OAuth and Express were removed (ADR 0012/0013, migration 0007). |

## 6. HTTP surface (`apps/api`, mounted at `/v1`)

- `GET /health`, `GET /openapi.json`
- `POST /webhooks/stripe/merchant/:token` (Company revenue events), `POST /webhooks/stripe-platform`
  (settlement `invoice.paid`), `POST /webhooks/wise`
- `/identity/*` (better-auth), `/auth/*`
- `/public/products` (marketplace listing)
- `/admin/*`, `/admin/partner-payouts/*` (platform admin)
- `/exchange-rates`
- `/organizations/*` with nested `links`, `products`, `conversions`, `commissions`,
  `monthly-statements`, `payout-runs`, `programs`, `analytics`, product `defaults`
- `/partner-profiles/*` with nested per-product `programs`, `commissions`, `conversions`,
  `analytics`, `promotion-assets`, `overview`, `membership`
- `/products/:id/memberships`, `/products/:id/membership-applications`, `/product-memberships`
- `/programs/:id/participations` (join)

Stripe events handled (`packages/billing/src/stripe/webhooks.ts`, `webhooks-connected.ts`):
`checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`checkout.session.expired`, `invoice.paid`, `charge.refunded`. Platform endpoint: `invoice.paid`
(settlement). **Not handled:** `customer.subscription.updated`, `customer.subscription.deleted`,
`charge.dispute.created`. Signature verification uses the SDK on the raw body. Idempotency comes
from `stripe_webhook_events` PK `(scope, id)` plus a claim step (`webhook-claim.ts`).

Redirect host: `GET /<slug>` → 302 with signed `lym_ref`; `GET /.lym-api/promotion-code?ref=`.

`apps/web` server routes: `/api/auth/$`, `/api/v1/$` (proxy), `/apply/$publicSlug/continue`.

## 7. Background jobs (`apps/api/src/scheduled`, Cron Triggers)

| Job | What it does | Target |
|---|---|---|
| `advance-commissions` | pending → approved once the holding period has elapsed | keep (worker) |
| `advance-programs` | program status sweep (scheduled→active→ended), link-cache refresh, Stripe promo-code side effects | adapt (program end dates) |
| `run-payouts` | monthly payout run: funded balance ≥ threshold → payout rows | rewrite as payout batch generation (approved → batch) |
| `reconcile-stuck-payouts` | Wise transfers stuck in `processing` | drop (Wise) |
| `detect-payment-defaults` | Company settlement default | move to platform |
| `apps/api/scripts/advance-commissions.ts`, `backfill-participation-ended-at.ts` | one-off scripts | drop |

## 8. Tests

| Location | Kind | Count | Needs |
|---|---|---|---|
| `packages/billing/test` | unit (pure domain + Stripe/Wise mocks) | 12 files | none |
| `packages/analytics/test`, `packages/validators/test`, `packages/attribution/test`, `packages/email/test` | unit | 14 | none |
| `packages/db/test` | integration | 12 | Postgres |
| `apps/api/test` | service unit/integration | 27 | partly Postgres |
| `apps/redirect/test` | `@cloudflare/vitest-pool-workers` | 2 | Workers runtime |
| `tests/api/*.spec.ts` | Playwright API end-to-end against a Node-hosted Hono server + Postgres, with signed Stripe test webhooks (`tests/fixtures/stripe.ts`) | 35 | Postgres |

CI (`.github/workflows/ci.yml`): Postgres 16 service, then `db:check`, `db:migrate`, `typecheck`,
`lint`, unit, integration, workers and API tests. Node 22 in CI; `.node-version` says 24. pnpm 11.4.

Tooling: Turborepo, ESLint 9 + typescript-eslint, Prettier 3 (`printWidth 100`), Vitest 4,
Playwright 1.57, tsx.

## 9. Differences from the brief's description of LYM

| # | Brief says | Code says |
|---|---|---|
| D1 | Next.js 15 | Already TanStack Start (web + home). No Next.js left. |
| D2 | Workers + Hono | True for `apps/api` (Hono). `apps/web` also uses the Hono RPC client. |
| D3 | Tinybird | Not present. Clicks go to **Cloudflare Analytics Engine**, and the dashboard analytics pages for clicks/visits use **mock data** (`docs/known-issues.md`). |
| D4 | Svix | Not present. No outbound webhooks exist at all. |
| D5 | Stripe Connect | Removed. Company Stripe uses a **restricted key with write access** to Coupons/Promotion codes. Partner payouts use **Wise**, not Connect. |
| D6 | "better-auth plugin architecture for the referral/commission system" | **No such plugin.** better-auth is used only for sign-in (magic link, Google, bearer). Referral/commission logic is plain services in `apps/api`. |
| D7 | Neon | True, plus Cloudflare Hyperdrive and a postgres.js path. |
| D8 | "MVP user stories for three roles" | `MVP.md` is 13 lines (scope only). Tests reference "Company stories 1-34, Partner stories 1-21, Admin stories 1-30", but **that stories document is not in the repo or in `modern`'s history**. `CONTEXT.md` (a 300-line glossary) is the real product spec. |
| D9 | dub.co-inspired partner dashboard | Plausible (shadcn dashboard, partner product switcher, analytics). Not verifiable from code. |
| D10 | Commission rules | Percentage only (bps). No flat amount. Per-**offering** overrides exist; per-**partner** overrides do **not** (the glossary mentions "negotiated terms", but no schema). Durations first_payment / fixed_months / lifetime **are implemented**, although `CONTEXT.md` still says only first_payment ships. |
| D11 | Ledger | Not append-only. Commission rows are updated in place (amount reduced, status changed). Per ADR 0005, refunds only affect **pending** commissions; after `approved`, refunds are ignored. |
| D12 | Attribution | Coupon code first, then a signed redirect token relayed via Checkout `metadata.lym_ref`. No `client_reference_id`, no customer metadata. Renewals attribute through `customer_purchases.external_subscription_id`, not customer metadata. |

## 10. Secret / PII / branding risks found in the snapshot

No live API keys, webhook secrets or private keys turned up in a regex scan
(`sk_/rk_/pk_`, `whsec_`, Resend, Google, PEM). gitleaks/trufflehog are not installed locally.
Phase 7 will run one (container or CI action) against the **target** repo.

| Risk | Where | Handling |
|---|---|---|
| A real personal email hardcoded as the **bootstrap platform admin** | `packages/auth/src/better-auth.ts`, `tests/api/user-role.spec.ts` | do not port; the first owner is created by a CLI/seed or the first sign-up |
| Personal emails in comments/config | `deploy.md`, `docs/deployment.md`, `apps/home/wrangler.jsonc`, `apps/web/wrangler.jsonc` | do not port |
| Cloudflare account ids, KV namespace ids, Hyperdrive ids, `*.workers.dev` subdomain | `apps/*/wrangler.jsonc`, `scripts/*` | do not port |
| Wise profile ids (sandbox + live) | `apps/api/wrangler.jsonc` | do not port |
| Production hostnames (`*.lym.sh`) and the brand name | ~60 files across code, tests, docs, i18n | scrub; grep gate in CI |
| A real customer's product/company name used in fixtures and docs | `MVP.md`, `podwise.md`, `tests/api/*`, `packages/billing/test/mvp-user-stories.test.ts`, `apps/home/*` | replace with fictional names (`Acme`, `example.com`) |
| `podwise.md`: another private product's internal affiliate architecture | repo root | do not migrate |
| `raw_event` jsonb stores full Stripe payloads (customer email/name/address) | `customer_purchases`, `abandoned_checkouts`, `stripe_webhook_events.payload` | target stores a minimized payload (ids, amounts, currency, metadata keys we own) |
| Partner bank details (holder name, address, masked account) | `partner_payout_accounts` | not ported (Wise) |
| Branding assets: logos, icons, OG/screens, `shadcn-lym.css` theme | `logo.svg`, `apps/*/public`, `apps/home/public/screens` | not ported; new neutral assets |
| Self-hosted webfonts (Archivo, Gloock, IBM Plex Mono, all SIL OFL) | `apps/web/public/fonts`, `apps/home/src/styles/fonts` | not copied; use a system font stack (avoids shipping OFL files) |
| Legal pages (privacy/terms) with company details | `apps/home/src/content/legal` | not ported |
