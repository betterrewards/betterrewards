# better-rewards

Self-hosted referral tracking and partner commissions for your SaaS.

better-rewards runs next to your product. It tracks referral clicks, reads payments from **your own
Stripe account**, computes partner commissions in an append-only ledger, and tells you whom to pay
and how much. Money never flows through better-rewards or any third party.

> **Status:** under active migration from a private predecessor project. See
> [`docs/migration/`](docs/migration/) for the plan. Not ready for production use yet.

> **TODO (license):** No license has been chosen yet. Until a `LICENSE` file is added, all rights
> are reserved. Do not publish this repository before the license decision is made.

## Quickstart

```sh
cp .env.example .env        # set AUTH_SECRET (openssl rand -base64 32), SMTP and your Stripe keys
docker compose up
```

Then open http://localhost:3000. You need PostgreSQL (bundled in compose), your Stripe keys and an
SMTP server, because sign-in is by email magic link (Google sign-in is optional). To try it
locally without a mail provider, set `SMTP_HOST=mailpit`, `SMTP_PORT=1025` and run
`docker compose --profile dev-mail up`. The inbox is at http://localhost:8025.

HTTPS on your own hostnames (app plus an optional short-link domain) through the bundled Caddy:

```sh
# .env: APP_URL=https://rewards.example.com, TRACKING_DOMAIN=go.example.com,
#       CADDY_SITES="rewards.example.com, go.example.com", TRUST_PROXY=true
docker compose --profile https up -d
```

## Repository layout

| Path | Contents |
|---|---|
| `apps/app` | TanStack Start: admin UI, partner portal, API, Stripe webhook and tracking routes |
| `apps/worker` | Background jobs (same Docker image, `node worker/index.mjs`) |
| `packages/core` | Commission rules, ledger, attribution: pure TypeScript, no framework imports |
| `packages/sdk` | Browser tracking snippet and server-side Stripe helpers |
| `packages/protocol` | Wire types for the optional network connection (skeleton) |
| `docs/` | Product, architecture and migration documentation |

## Development

Requires Node 24 and pnpm 11. TypeScript 7 (native `tsc`).

```sh
pnpm install
docker compose up -d postgres
pnpm dev            # app on http://localhost:3000
pnpm test           # unit + integration tests
pnpm lint           # oxlint (type-aware) + oxfmt --check + brand check
pnpm format         # oxfmt + oxlint --fix
pnpm typecheck
pnpm build
```
