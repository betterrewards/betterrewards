# betterrewards

Self-hosted referral tracking and partner commissions for your SaaS.

betterrewards runs next to your product. It tracks referral clicks, reads payments from
**your own Stripe account**, computes partner commissions in an append-only ledger, and tells
you whom to pay and how much. Money never flows through betterrewards or any third party: you
pay partners yourself from a CSV export and mark them paid; your own systems can follow along
through a signed `payout.confirmed` webhook.

## What it does

- **Tracking:** `https://your-saas.com/?via=<code>` plus a 2.4 KB snippet, or optional short
  links on your own domain (`https://go.your-saas.com/<code>`). First-party cookies only.
- **Attribution:** the click id is written into Stripe at signup or checkout, so renewals are
  attributed without cookies. A partner's Stripe promotion code beats a click.
- **Commissions:** percent or flat; first payment, N months or lifetime; per-partner
  overrides; a hold period during which refunds and chargebacks reverse the commission.
- **Ledger:** append-only entries (pending → approved → paid | void), enforced by the database.
- **Payouts:** a preview of who is ready, batches per partner and currency on a payout day you
  choose, CSV export, "mark all paid", statements, and a signed `payout.confirmed` notification.
- **Programs:** end dates and archiving stop new attribution, links and codes; customers already
  referred keep earning. A program's Stripe coupon applies only to its products.
- **Setup:** a guided tracking install with a live check, and a get-started checklist.
- **Recruiting:** a branded join page with full terms, an optional partner agreement, email
  invitations, and self-referral blocking.
- **Insight:** analytics by time range, program, partner, traffic source and channel; conversions
  with what was sold; an audit log.
- **Partner portal:** a link builder with QR codes, discount code, analytics, earnings, balance and
  next payout date, statements, other open programs, a self-chosen code, and account controls
  (export, leave, delete). English and Chinese.

## Choose how to run it

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fbetterrewards%2Fbetterrewards&project-name=betterrewards&repository-name=betterrewards&env=AUTH_SECRET%2CCRON_SECRET%2COWNER_EMAIL%2CEMAIL_FROM%2CRESEND_API_KEY&envDefaults=%7B%22EMAIL_FROM%22%3A%22Rewards%20%3Conboarding%40resend.dev%3E%22%7D&envDescription=AUTH_SECRET%20and%20CRON_SECRET%3A%20long%20random%20values%20%28openssl%20rand%20-base64%2032%29.%20OWNER_EMAIL%3A%20you%3B%20your%20first%20sign-in%20makes%20you%20the%20owner.%20RESEND_API_KEY%3A%20from%20resend.com.%20Until%20you%20verify%20a%20domain%20there%2C%20keep%20EMAIL_FROM%20and%20use%20your%20Resend%20account%20address%20as%20OWNER_EMAIL.&envLink=https%3A%2F%2Fbetterrewards.network%2Fdocs%2Fdeploy-vercel&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%5D)
[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/betterrewards/betterrewards)

All three run the same code against the same Postgres schema, so you can switch later. The
buttons copy the repository to your GitHub account and deploy it; the guides below say what they
ask for.

| | Docker (`docker compose`) | Vercel | Cloudflare Workers |
|---|---|---|---|
| Good for | a VPS or your own server, everything in one place | no server to look after, deploys from git | no server to look after, runs at the edge |
| You need | Docker | a Vercel account (Hobby is free but non-commercial; Pro for running a business), a Postgres such as Neon | Workers Paid (USD 5 a month), a Postgres such as Neon |
| Email | SMTP or Resend | SMTP or Resend | Cloudflare Email Service or Resend |
| Background jobs | the `worker` container | after each request, and a schedule (every 15 minutes, or every minute on Pro) | after each request, and every minute |
| HTTPS | optional Caddy profile | Vercel domains | Cloudflare custom domains |
| Guide | [Quickstart](#quickstart) below | [Deploy on Vercel](docs/guides/deploy-vercel.md) | [Deploy on Cloudflare](docs/guides/deploy-cloudflare.md) |

Either way you need a Stripe account and a way to send email (sign-in is by magic link).

## Quickstart

With Docker. You need Docker, a way to send email (SMTP or [Resend](https://resend.com)) and a
Stripe account.

```sh
cp .env.example .env
#   AUTH_SECRET=$(openssl rand -base64 32)
#   SMTP_HOST=... EMAIL_FROM=...         # or EMAIL_TRANSPORT=resend RESEND_API_KEY=...,
#                                        # or the bundled mail catcher, below
#   STRIPE_API_KEY=rk_... STRIPE_WEBHOOK_SECRET=whsec_...
docker compose up -d

# Make yourself the owner (once):
docker compose exec worker node worker/index.mjs create-owner you@example.com
```

Open http://localhost:3000, sign in with that email, and follow the checklist on the Overview
page. The full walkthrough is in the [product owner guide](https://betterrewards.network/docs/getting-started-product).
Only PostgreSQL (bundled), your Stripe keys and email (SMTP or Resend) are required.

Everyone else who signs in gets a partner account. To hand ownership to someone else later, run
`create-owner other@example.com --replace` (the current owner becomes an admin).

No mail provider yet? Set `SMTP_HOST=mailpit` and `SMTP_PORT=1025`, run
`docker compose --profile dev-mail up`, and read sign-in emails at http://localhost:8025.

Next steps:

1. [Stripe setup](docs/guides/stripe-setup.md): restricted key permissions and webhook events.
2. [Tracking and domains](docs/guides/tracking-and-domains.md): the snippet, short links and
   passing the click id to Stripe. Includes the Safari cookie caveat.
3. [Payouts and webhooks](docs/guides/payouts-and-webhooks.md): CSV payouts and `payout.confirmed`.

### HTTPS on your own domains

The optional Caddy profile serves the app and the tracking domain with automatic certificates:

```sh
# .env
APP_URL=https://rewards.example.com
TRACKING_DOMAIN=go.example.com
CADDY_SITES="rewards.example.com, go.example.com"
TRUST_PROXY=true

docker compose --profile https up -d
```

## Deploy on Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fbetterrewards%2Fbetterrewards&project-name=betterrewards&repository-name=betterrewards&env=AUTH_SECRET%2CCRON_SECRET%2COWNER_EMAIL%2CEMAIL_FROM%2CRESEND_API_KEY&envDefaults=%7B%22EMAIL_FROM%22%3A%22Rewards%20%3Conboarding%40resend.dev%3E%22%7D&envDescription=AUTH_SECRET%20and%20CRON_SECRET%3A%20long%20random%20values%20%28openssl%20rand%20-base64%2032%29.%20OWNER_EMAIL%3A%20you%3B%20your%20first%20sign-in%20makes%20you%20the%20owner.%20RESEND_API_KEY%3A%20from%20resend.com.%20Until%20you%20verify%20a%20domain%20there%2C%20keep%20EMAIL_FROM%20and%20use%20your%20Resend%20account%20address%20as%20OWNER_EMAIL.&envLink=https%3A%2F%2Fbetterrewards.network%2Fdocs%2Fdeploy-vercel&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%5D)

The button creates the project with a Neon database and asks for five settings. The first
request creates the database tables, and your first sign-in as `OWNER_EMAIL` makes you the
owner: no terminal needed. Background jobs run after each request and on a Vercel Schedule.
Step by step, by hand too, including what Hobby and Pro change:
[docs/guides/deploy-vercel.md](docs/guides/deploy-vercel.md).

## Deploy on Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/betterrewards/betterrewards)

The same code also runs as a Cloudflare Worker (Workers Paid), with Postgres on Neon through
Hyperdrive and email through Cloudflare Email Service or Resend. Background jobs run in the
Worker: after each request and on a per-minute cron trigger. The button asks for your
database's connection string and three settings; afterwards, turn Hyperdrive's query caching
off. Step by step, by hand too:
[docs/guides/deploy-cloudflare.md](docs/guides/deploy-cloudflare.md).

## Repository layout

| Path | Contents |
|---|---|
| `apps/app` | TanStack Start: admin UI, partner portal, API, Stripe webhook and tracking routes; built for Node (Docker), Vercel (`BR_TARGET=vercel`) or as a Cloudflare Worker (`BR_TARGET=cloudflare`) |
| `apps/worker` | Background jobs and `migrate` (same Docker image, `node worker/index.mjs`) |
| `packages/core` | Commission rules, ledger, attribution, payouts: pure TypeScript, no framework imports |
| `packages/sdk` | Browser snippet (`/v1/br.js`) and server-side Stripe helpers |
| `packages/protocol` | Wire types and signing for the optional network connection (off by default) |
| `docs/` | Architecture, guides, product docs, decisions, migration notes |

See [ARCHITECTURE.md](docs/ARCHITECTURE.md), [SECURITY.md](SECURITY.md) and
[CONTRIBUTING.md](CONTRIBUTING.md).

## Development

Requires Node 24, pnpm 11 and Docker (for Postgres). TypeScript 7 (native `tsc`).

```sh
pnpm install
docker compose up -d postgres
export DATABASE_URL=postgres://betterrewards:betterrewards@localhost:5432/betterrewards
pnpm db:migrate && pnpm seed       # schema + fictional demo data (owner: owner@example.com)
pnpm create-owner you@example.com  # or make yourself the owner
pnpm dev                           # app on http://localhost:3000 (needs the .env variables)
pnpm test                          # set TEST_DATABASE_URL to include the Postgres tests
pnpm lint                          # oxlint (type-aware) + oxfmt --check + brand check
pnpm typecheck && pnpm build
```

## License

[MIT](LICENSE). The bundled fonts (Gloock, Archivo, IBM Plex Mono in `apps/app/public/fonts`) are
licensed under the SIL Open Font License 1.1; their license texts are next to the font files.
