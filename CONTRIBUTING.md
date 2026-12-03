# Contributing

Thanks for helping. This guide covers the local setup, the rules the code follows and how to test.

## Setup

Node 24, pnpm 11, Docker.

```sh
pnpm install
docker compose up -d postgres
export DATABASE_URL=postgres://betterrewards:betterrewards@localhost:5432/betterrewards
export TEST_DATABASE_URL=$DATABASE_URL          # integration tests create throwaway databases
pnpm db:migrate && pnpm seed                   # demo data; owner is owner@example.com
cp .env.example .env                           # fill in, then:
pnpm dev
```

`docker compose --profile dev-mail up -d mailpit` gives you a local inbox for sign-in emails
(`SMTP_HOST=localhost`, `SMTP_PORT=1025`, inbox at http://localhost:8025).

## Before opening a pull request

```sh
pnpm lint        # oxlint --type-aware --deny-warnings and oxfmt --check
pnpm typecheck   # TypeScript 7
pnpm test        # unit tests; Postgres tests run when TEST_DATABASE_URL is set
pnpm build
```

`pnpm format` fixes formatting. CI runs all of the above plus a gitleaks scan, a Docker build and
Vercel and Cloudflare Worker builds. To check them locally: `cd apps/app && BR_TARGET=vercel
pnpm build` and `cd apps/app && WRANGLER_CONFIG=wrangler.example.jsonc pnpm build:cf`.

The app runs as a Node server (Docker), as Vercel Functions and as a Cloudflare Worker. On Cloudflare a database
connection must not outlive its request, so take the database, mailer and job sender from
`getContext()` inside the handler, never from a module-level variable, and don't keep promises
in module-level caches.

## Where code goes

| Change | Place |
|---|---|
| A business rule (commission math, durations, ledger transitions, attribution, payouts) | `packages/core`, with a unit test written first. No Node, database or framework imports (lint enforces this). |
| Persistence, billing/payout adapters, orchestration | `apps/app/src/server/services`, `stripe/`, `billing/` or `payout-providers/` |
| Client SDKs & provider normalizers | `plugins/clients/` (`web`, `expo`) and `plugins/billing/` (`stripe`, `apple-iap`, `google-play`, `revenuecat`) |
| UI data access | a server function in `apps/app/src/server/fns`, which checks the role and calls a service |
| HTTP endpoint | a route in `apps/app/src/routes/api` (or top-level public routes in `apps/app/src/routes`), kept thin: validate, call a service, return |
| Background work | a handler in `apps/app/src/server/jobs`, added to `createJobHandlers` (used by the Docker worker, Vercel `/api/cron/tick` and Cloudflare scheduled ticks); a schedule goes in `jobs/schedules.ts` |
| Schema | `apps/app/src/server/db/schema`, then `pnpm --filter @betterrewards/app db:generate`. Hand-written SQL (triggers) goes in a `db:custom` migration. Never edit an applied migration. |

The commission ledger is append-only. Do not add code that updates amounts or deletes entries;
add a reversing entry instead. The database will refuse it anyway.

## Tests

- `packages/core/test`: fast unit tests for every rule.
- `apps/app/test/db`: schema, constraints and ledger triggers against Postgres.
- `apps/app/test/e2e`: the acceptance flow (signed Stripe test fixtures through the webhook
  intake, processing, approval, refunds, payouts) and the worker jobs.
- `apps/app/test/recorded`: deterministic replay tests built from recorded Stripe, Apple App Store
  and Google Play sandbox lifecycles (`scripts/e2e-*` drive live sandbox runs).

Fixtures use fictional data only (`example.com`, made-up Stripe ids). Never paste real customer
data, real keys or real event payloads into tests.

## UI text

Every visible string is in `apps/app/src/i18n/messages.ts` in English and Chinese. Add both
when you add one.

## Commits

Small, focused commits in English. Describe what changed and why.
