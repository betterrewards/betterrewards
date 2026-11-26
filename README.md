<div align="center">

<a href="https://betterrewards.network">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/wordmark-dark.svg">
    <img src=".github/assets/wordmark-light.svg" alt="betterrewards" width="420">
  </picture>
</a>

### The partner program you own.

Self-hosted referral tracking and partner commissions for your SaaS,<br>
running next to your product and reading payments from **your own Stripe account**.

[![CI](https://img.shields.io/github/actions/workflow/status/betterrewards/betterrewards/ci.yml?branch=main&style=flat&label=CI&labelColor=17183b&color=1c2bb5)](https://github.com/betterrewards/betterrewards/actions/workflows/ci.yml)
[![Stripe end-to-end](https://img.shields.io/github/actions/workflow/status/betterrewards/betterrewards/e2e-stripe.yml?branch=main&style=flat&label=Stripe%20end-to-end&labelColor=17183b&color=1c2bb5)](https://github.com/betterrewards/betterrewards/actions/workflows/e2e-stripe.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-1c2bb5?style=flat&labelColor=17183b)](LICENSE)

[Website](https://betterrewards.network) · [Docs](https://betterrewards.network/docs) · [Deploy](#deploy) · [Quickstart](#quickstart) · [Architecture](docs/ARCHITECTURE.md)

<br>

<img src=".github/assets/owner-console.png" alt="The owner console: revenue driven, verified sales, active partners, commission accrued, revenue against commission, three applications waiting, the live program and the next payout" width="100%">

</div>

## Why betterrewards

- **Your Stripe, your money.** Commissions are computed from payments in your own Stripe account.
  Money never flows through betterrewards or any third party: you pay partners yourself and
  mark them paid. No platform fee, no revenue share.
- **Your brand.** It runs on your domain with your name and logo on the sign-in page, the
  partner portal, the tab icon and every email.
- **Your data.** One Postgres database you own. MIT licensed, so anyone can run, change and host it.
- **Numbers you can trust.** Every commission traces back to a verified Stripe payment, in an
  append-only ledger that the database itself enforces. Refunds and chargebacks during the hold
  period reverse it.

## How it works

```mermaid
flowchart LR
  A["Partner shares<br/>your-saas.com/?via=ada"] --> B["Snippet stores<br/>a first-party click id"]
  B --> C["Click id written into<br/>Stripe at checkout"]
  C --> D["Stripe webhook:<br/>paid, refunded, disputed"]
  D --> E["Ledger: pending → approved<br/>after the hold period"]
  E --> F["Payout batch and CSV<br/>you pay, mark paid"]
  F --> G["Signed payout.confirmed<br/>to your systems"]
```

Renewals are attributed through Stripe, without cookies, and a partner's Stripe promotion code
beats a click.

## What's inside

<table>
<tr>
<td width="50%" valign="top">

**For you, the owner**

- **Programs:** percent or flat; first payment, N months or lifetime; per-partner overrides; a
  hold period; end dates and archiving. A program's Stripe coupon applies only to its products.
- **Recruiting:** a branded join page with full terms, an optional partner agreement, email
  invitations and self-referral blocking.
- **Payouts:** who is ready, batches per partner and currency on a payout day you choose, CSV
  export, "mark all paid", statements and a signed `payout.confirmed` webhook.
- **Insight:** analytics by time range, program, partner, traffic source and channel;
  conversions with what was sold; an audit log.
- **Setup:** a setup wizard and a guided tracking install with a live check. Add admins to
  your team.

</td>
<td width="50%" valign="top">

**For your partners**

- **Links:** `?via=<code>` on any page of your site, optional short links on your own domain
  (`go.your-saas.com/<code>`), a link builder with QR codes and a discount code.
- **Earnings:** clicks, customers, commissions with their status, balance and the next payout
  date, statements.
- **Account:** a self-chosen code, payout details stored encrypted, other open programs, and
  export, leave or delete.
- **Emails** when they are approved, earn, get paid or need a payout method.
- **English and Chinese.**

</td>
</tr>
</table>

<img src=".github/assets/partner-portal.png" alt="The partner portal: clicks, customers referred, earnings and payable balance, a performance chart, the next payout, links and codes, and recent commissions" width="100%">

## Deploy

Three ways to run it, all on the same code and the same Postgres schema, so you can switch later.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fbetterrewards%2Fbetterrewards&project-name=betterrewards&repository-name=betterrewards&env=AUTH_SECRET%2CCRON_SECRET%2COWNER_EMAIL%2CEMAIL_FROM%2CRESEND_API_KEY&envDefaults=%7B%22EMAIL_FROM%22%3A%22Rewards%20%3Conboarding%40resend.dev%3E%22%7D&envDescription=AUTH_SECRET%20and%20CRON_SECRET%3A%20long%20random%20values%20%28openssl%20rand%20-base64%2032%29.%20OWNER_EMAIL%3A%20you%3B%20your%20first%20sign-in%20makes%20you%20the%20owner.%20RESEND_API_KEY%3A%20from%20resend.com.%20Until%20you%20verify%20a%20domain%20there%2C%20keep%20EMAIL_FROM%20and%20use%20your%20Resend%20account%20address%20as%20OWNER_EMAIL.&envLink=https%3A%2F%2Fbetterrewards.network%2Fdocs%2Fdeploy-vercel&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%5D)
<a href="https://deploy.workers.cloudflare.com/?url=https://github.com/betterrewards/betterrewards"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare" height="32"></a>

The buttons copy the repository to your GitHub account and deploy it. The first request creates
the database tables, and your first sign-in as `OWNER_EMAIL` makes you the owner: no terminal
needed. Add your own domain in the dashboard afterwards; no code change.

| | Docker (`docker compose`) | Vercel | Cloudflare Workers |
|---|---|---|---|
| Good for | a VPS or your own server, everything in one place | no server to look after, deploys from git | no server to look after, runs at the edge |
| You need | Docker | a Vercel account (Hobby is free but non-commercial; Pro for running a business), a Postgres such as Neon | Workers Paid (USD 5 a month), a Postgres such as Neon |
| Email | SMTP or Resend | SMTP or Resend | Cloudflare Email Service or Resend |
| Background jobs | the `worker` container | after each request, and a schedule (every 15 minutes, or every minute on Pro) | after each request, and every minute |
| HTTPS | optional Caddy profile | Vercel domains | Cloudflare custom domains |
| Guide | [Quickstart](#quickstart) below | [Deploy on Vercel](docs/guides/deploy-vercel.md) | [Deploy on Cloudflare](docs/guides/deploy-cloudflare.md) |

Every option needs a Stripe account and a way to send email (sign-in is by magic link).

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

Open http://localhost:3000, sign in with that email and follow the setup wizard. The full
walkthrough is in the [product owner guide](https://betterrewards.network/docs/getting-started-product).

Everyone else who signs in gets a partner account. To hand ownership to someone else later, run
`create-owner other@example.com --replace` (the current owner becomes an admin).

No mail provider yet? Set `SMTP_HOST=mailpit` and `SMTP_PORT=1025`, run
`docker compose --profile dev-mail up`, and read sign-in emails at http://localhost:8025.

<details>
<summary><b>HTTPS on your own domains</b></summary>

The optional Caddy profile serves the app and the tracking domain with automatic certificates:

```sh
# .env
APP_URL=https://rewards.example.com
TRACKING_DOMAIN=go.example.com
CADDY_SITES="rewards.example.com, go.example.com"
TRUST_PROXY=true

docker compose --profile https up -d
```

</details>

## Guides

| | |
|---|---|
| [Stripe setup](docs/guides/stripe-setup.md) | restricted key permissions and webhook events |
| [Tracking and domains](docs/guides/tracking-and-domains.md) | the snippet, short links, passing the click id to Stripe, the Safari cookie caveat |
| [Payouts and webhooks](docs/guides/payouts-and-webhooks.md) | CSV payouts and `payout.confirmed` |
| [Deploy on Vercel](docs/guides/deploy-vercel.md) | the button, or by hand; what Hobby and Pro change |
| [Deploy on Cloudflare](docs/guides/deploy-cloudflare.md) | the button, or by hand; Hyperdrive and Email Service |
| [Network](docs/guides/network.md) | the optional listing on betterrewards.network (off by default) |
| [Architecture](docs/ARCHITECTURE.md) | how the pieces fit, and [the decisions behind them](docs/decisions/README.md) |

## Development

Requires Node 24, pnpm 11 and Docker (for Postgres). TypeScript 7 (native `tsc`).

```sh
pnpm install
docker compose up -d postgres
export DATABASE_URL=postgres://betterrewards:betterrewards@localhost:5432/betterrewards
pnpm db:migrate && pnpm seed       # schema + fictional demo data (owner: owner@example.com)
pnpm demo                          # or the fuller demo in the screenshots (owner@acme.example.com)
pnpm create-owner you@example.com  # or make yourself the owner
pnpm dev                           # app on http://localhost:3000 (needs the .env variables)
pnpm test                          # set TEST_DATABASE_URL to include the Postgres tests
pnpm lint                          # oxlint (type-aware) + oxfmt --check
pnpm typecheck && pnpm build
```

| Path | Contents |
|---|---|
| `apps/app` | TanStack Start: admin UI, partner portal, API, Stripe webhook and tracking routes; built for Node (Docker), Vercel (`BR_TARGET=vercel`) or as a Cloudflare Worker (`BR_TARGET=cloudflare`) |
| `apps/worker` | Background jobs and `migrate` (same Docker image, `node worker/index.mjs`) |
| `packages/core` | Commission rules, ledger, attribution, payouts: pure TypeScript, no framework imports |
| `packages/sdk` | Browser snippet (`/v1/br.js`, 2.4 KB) and server-side Stripe helpers |
| `packages/protocol` | Wire types and signing for the optional network connection (off by default) |
| `docs/` | Architecture, guides, product docs, decisions |

## Contributing and security

Issues and pull requests are welcome: start with [CONTRIBUTING.md](CONTRIBUTING.md). Please
report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). The bundled fonts (Gloock, Archivo, IBM Plex Mono in `apps/app/public/fonts`) are
licensed under the SIL Open Font License 1.1; their license texts are next to the font files.
