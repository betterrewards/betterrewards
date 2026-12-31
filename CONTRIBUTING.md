# Contributing

Thanks for helping. This guide covers local setup, where code goes and how to test.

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

More commands:

```sh
pnpm demo                          # the fuller demo in the README's screenshots (owner@acme.example.com)
pnpm create-owner you@example.com  # make yourself the owner
pnpm dev:all                       # app and worker together: `pnpm dev` alone leaves emails,
                                   # automatic approvals and payout batches queued
pnpm test:e2e                      # the browser suite on a fresh Docker stack
```

## The repository

| Path | Contents |
|---|---|
| `apps/app` | TanStack Start: admin UI, partner portal, API, webhooks and tracking routes; built for Node (Docker), Vercel (`BR_TARGET=vercel`) or as a Cloudflare Worker (`BR_TARGET=cloudflare`) |
| `apps/worker` | background jobs and `migrate` (same Docker image, `node worker/index.mjs`) |
| `packages/core` | commission rules, ledger, attribution, payouts: pure TypeScript, no framework imports |
| `packages/sdk` | shared attribution constants: cookie and parameter names, the click id format |
| `plugins/clients` | the browser snippet (`/v1/br.js`) and the Expo SDK |
| `plugins/billing` | one package per billing provider: verification and normalizing its events |
| `plugins/imports` | one package per affiliate platform to import from |
| `e2e` | Playwright suites against the Docker image, and sandbox runs for each billing provider and payout rail |
| `docs` | architecture, guides, product docs, decisions |

## Before opening a pull request

```sh
pnpm verify      # typecheck, lint/format check, tests
pnpm build       # also regenerates the route tree
```

CI adds a gitleaks scan, a Docker build and Vercel and Cloudflare Worker builds. To check the
serverless builds locally: `cd apps/app && BR_TARGET=vercel pnpm build` and
`cd apps/app && pnpm build:cf` (the Worker without bindings, as the deploy button builds it).

## Where code goes

| Change | Place |
|---|---|
| A business rule (commission math, durations, ledger transitions, attribution, payouts) | `packages/core`, with a unit test written first |
| Persistence and orchestration | `apps/app/src/server/services` |
| A billing provider (settings, event processing, connector, its setup server functions) | `apps/app/src/server/billing/providers/<provider>/` (`connector.ts`, `env.ts`, `config.ts`, `schema.ts`, `fns.ts`), its entry in `src/lib/billing-providers.ts`, listed in `billing/connectors.ts` and `billing/env.ts`; ledger writes go through `billing/ledger.ts` |
| A payout channel | `apps/app/src/server/payout-providers/providers/<channel>/` (`provider.ts`, `env.ts`, `config.ts`, `schema.ts`, `fns.ts`), its entry in `src/lib/payout-channels.ts`, listed in `payout-providers/registry.ts` and `payout-providers/env.ts` |
| Importing from another affiliate platform | `plugins/imports/<platform>/` (`client.ts` for its API, `rows.ts` for turning its data into standard rows), listed in `apps/app/src/server/services/import-sources.ts`; the import itself never changes for a platform |
| Client SDKs & provider normalizers | `plugins/clients/` (`web`, `expo`) and `plugins/billing/` (`stripe`, `paddle`, `polar`, `creem`, `dodo`, `waffo`, `app-store`, `google-play`, `revenuecat`) |
| UI data access | a server function in `apps/app/src/server/fns`, which checks the role and calls a service |
| HTTP endpoint | a route in `apps/app/src/routes/api` (or top-level public routes), kept thin: validate, call a service, return |
| Background work | a handler in `apps/app/src/server/jobs`, added to `createJobHandlers`; a schedule goes in `jobs/schedules.ts` |
| Schema | `apps/app/src/server/db/schema`, then `pnpm --filter @betterrewards/app db:generate`; for a hand-written migration (triggers, data, a rename drizzle-kit would ask about), `db:custom`, then `db:snapshot` so the next generated one starts from it. Each journal `when` must be later than the one before (a repo test checks) |

The invariant suite in `apps/app/test/unit/repo-invariants.test.ts` turns the repository rules into
failing tests, including the ratchet for new inline UI strings. Fix the failure rather than
adding a note to this file.

## Tests

The suite is a pyramid: many fast unit tests, a broad integration layer against real Postgres, a
recorded-replay layer for provider lifecycles, and a thin live-sandbox layer on top. Assert on
observable effects (ledger rows, outcomes) through the helpers in `apps/app/test/helpers`
(tenancy/seed factories and ledger readers), not on internal return shapes or table/column names.
See [TESTING.md](TESTING.md) for how each layer works, the authoring rules and the coverage ratchet.

- `packages/core/test`, `plugins/*/test`: fast unit tests for every rule.
- `apps/app/test/db`: schema, constraints and ledger triggers against Postgres.
- `apps/app/test/integration`: the acceptance flows and the worker jobs, in-process against a
  throwaway Postgres database created by `test/helpers/test-db.ts`, as one tenant under row-level
  security (`docs/ARCHITECTURE.md`, "Tenancy").
- `apps/app/test/recorded`: deterministic replay of recorded provider lifecycles (`scripts/e2e-*`
  drive live sandbox runs; they are smoke checks against real provider sandboxes, not the gate).

## Commits

Small, focused commits in English. Describe what changed and why.
