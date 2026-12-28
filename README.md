<div align="center">

<a href="https://betterrewards.network">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/wordmark-dark.svg">
    <img src=".github/assets/wordmark-light.svg" alt="betterrewards" width="420">
  </picture>
</a>

### Open-source affiliate software for SaaS and mobile apps.

Run your own affiliate, referral or partner program: self-hosted, MIT licensed,<br>
reading payments from **your own** Stripe, Paddle, Polar, Creem, Dodo Payments, App Store,<br>
Google Play or RevenueCat.

[![CI](https://img.shields.io/github/actions/workflow/status/betterrewards/betterrewards/ci.yml?branch=main&style=flat&label=CI&labelColor=17183b&color=1c2bb5)](https://github.com/betterrewards/betterrewards/actions/workflows/ci.yml)
[![Stripe end-to-end](https://img.shields.io/github/actions/workflow/status/betterrewards/betterrewards/e2e-stripe.yml?branch=main&style=flat&label=Stripe%20end-to-end&labelColor=17183b&color=1c2bb5)](https://github.com/betterrewards/betterrewards/actions/workflows/e2e-stripe.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-1c2bb5?style=flat&labelColor=17183b)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-join%20the%20community-1c2bb5?style=flat&labelColor=17183b&logo=discord&logoColor=white)](https://discord.gg/9G6wgVFAWC)

[Website](https://betterrewards.network) · [Docs](https://betterrewards.network/docs) · [Discord](https://discord.gg/9G6wgVFAWC) · [Deploy](#deploy) · [Quickstart](#quickstart) · [Architecture](docs/ARCHITECTURE.md)

<br>

<img src=".github/assets/owner-console.png" alt="The owner console: revenue driven, verified sales, active partners, commission accrued, revenue against commission, three applications waiting, the live program and the payouts ready to batch" width="100%">

</div>

## Why BetterRewards

- **Your billing, your money.** Commissions are computed from payments in your own Stripe,
  Paddle, Polar, Creem or Dodo Payments account, App Store, Google Play or RevenueCat. Money never flows through BetterRewards: you pay
  partners from your own accounts, by hand or in one click through PayPal or Wise. No platform
  fee, no revenue share.
- **Your brand.** It runs on your domain with your name and logo on the public program directory,
  join pages, sign-in page, partner portal, tab icon and every email.
- **Your data.** One Postgres database you own. MIT licensed, so anyone can run, change and host it.
- **Numbers you can trust.** Every commission traces back to a payment verified with your
  payment provider, Apple or Google, in an append-only ledger that the database itself enforces. Refunds and chargebacks during the hold
  period reverse it.

## How it works

```mermaid
flowchart LR
  A["Partner shares<br/>your-saas.com/?via=ada"] --> B["Snippet stores<br/>a first-party click id"]
  B --> C["Click id written into<br/>the checkout (Stripe, Paddle, …)"]
  C --> D["Provider webhook:<br/>paid, refunded, disputed"]
  D --> E["Ledger: pending → approved<br/>after the hold period"]
  E --> F["Payout batch: by hand,<br/>or via PayPal / Wise"]
  F --> G["Signed payout.confirmed<br/>to your systems"]
```

Renewals are attributed through the payment provider, without cookies, and a partner's
promotion code beats a click. In iOS and Android apps the click id travels in StoreKit's `appAccountToken`, Play
Billing's `obfuscatedAccountId` or a RevenueCat attribute, and the instance verifies each purchase
with Apple or Google before crediting it.

## What's inside

<table>
<tr>
<td width="50%" valign="top">

**For you, the owner**

- **Programs:** percent or flat; first payment, N months or lifetime; per-partner overrides and
  partner groups (one shared layer of terms per program); a hold period; end dates and
  archiving. A program's coupon applies only to its products.
- **Recruiting:** a public partner directory (`/`) and branded join pages with an earnings
  estimator, dynamic FAQ, inline email/Google sign-in, optional partner agreement, `robots.txt` /
  `sitemap.xml`, email invitations and self-referral blocking. Applications carry the partner's
  channels and optional proof; approve them by hand or automatically.
- **Billing:** Stripe, Paddle, Polar, Creem or Dodo Payments for the web; App Store (StoreKit 2),
  Google Play Billing or RevenueCat for iOS and Android, with an Expo SDK. Renewals and refunds are reconciled automatically.
- **Payouts & currencies:** commissions stay in the customer's payment currency with an optional
  display currency for reports (daily ECB rates); payout batches per partner and currency on a
  payout day you choose; pay in one click through the PayPal Payouts or Wise API, or by hand with
  the CSV and "mark all paid"; statements and a signed `payout.confirmed` webhook. Sale
  notifications also reach Slack and Discord channels. Risk hints point out shared payout details,
  one-time emails, advertising clicks and self-purchases before you pay; they never block anyone.
- **Insight:** analytics by time range, program, partner, traffic source and channel;
  conversions with what was sold; an audit log.
- **Setup:** a four-step setup wizard (brand, program, sales tracking, launch), a guided
  tracking install with a live check, and one Integrations page for every provider. Add admins
  to your team.

</td>
<td width="50%" valign="top">

**For your partners**

- **Links:** `?via=<code>` on any page of your site, optional short links on your own domain
  (`go.your-saas.com/<code>`), a link builder with QR codes and a discount code. Ready-to-post
  program materials (text with each partner's own link/code filled in, site links stamped with
  their `?via=`, downloadable images) appear on the same page.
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

Three ways to run it, all on the same code and the same Postgres schema (Postgres 15 or later), so
you can switch later. Each gives you a standalone instance: one business, its own database. The
[hosted version](https://betterrewards.network) runs this same code with many businesses in one
database ([Tenancy](docs/ARCHITECTURE.md#tenancy)).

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
| Background jobs | the `worker` container (or `JOBS_MODE=inline` for single-container / Neon scale-to-zero) | after each request, and a schedule (daily by default for Hobby, or every 6 hours on Pro) | after each request, and every 6 hours (`0 */6 * * *`) so Neon scales to zero |
| HTTPS | optional Caddy profile | Vercel domains | Cloudflare custom domains |
| Guide | [Quickstart](#quickstart) below | [Deploy on Vercel](docs/guides/deploy-vercel.md) | [Deploy on Cloudflare](docs/guides/deploy-cloudflare.md) |

Every option needs a billing provider (a web one such as Stripe or Paddle, App Store, Google Play
or RevenueCat) and a way
to send email (sign-in is by magic link).

## Quickstart

With Docker. You need Docker, a way to send email (SMTP or [Resend](https://resend.com)) and a
billing provider: Stripe, Paddle, Polar, Creem or Dodo Payments for the web, or App Store, Google
Play or RevenueCat for apps.

```sh
cp .env.example .env
#   AUTH_SECRET=$(openssl rand -base64 32)
#   SMTP_HOST=... EMAIL_FROM=...         # or EMAIL_TRANSPORT=resend RESEND_API_KEY=...,
#                                        # or the bundled mail catcher, below
#   STRIPE_API_KEY=rk_... STRIPE_WEBHOOK_SECRET=whsec_...   # optional: or connect any provider
#                                        # in the admin after signing in
docker compose up -d

# Make yourself the owner (once):
docker compose exec worker node worker/index.mjs create-owner you@example.com
```

Open http://localhost:3000, sign in with that email and follow the setup wizard. The full
walkthrough is in the [product owner guide](https://betterrewards.network/docs/getting-started-product).

Everyone else who signs in gets a partner account. To hand ownership to someone else later, run
`create-owner other@example.com --replace` (the current owner becomes an admin). Turn on two-step
verification under Settings; `reset-two-step you@example.com` turns it off again for someone who lost
their phone and recovery codes.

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

Prebuilt Worker: `node scripts/worker/build.mjs` builds the app as a Cloudflare Worker for hosts
that wrap it in a Worker of their own, with the Admin API's `openapi.json`
([scripts/worker/build.mjs](scripts/worker/build.mjs)). Nothing is published: a host builds it
from the commit it chooses.

## Does it fit your product?

How a sale finds its partner, what refunds do, and where the limits are:
[in-app purchases](https://betterrewards.network/affiliate-software/in-app-purchases) ·
[RevenueCat](https://betterrewards.network/affiliate-software/revenuecat) ·
[Expo](https://betterrewards.network/affiliate-software/expo) ·
[Paddle](https://betterrewards.network/affiliate-software/paddle) ·
[Polar](https://betterrewards.network/affiliate-software/polar) ·
[Dodo Payments](https://betterrewards.network/affiliate-software/dodo-payments) ·
[compared with Rewardful](https://betterrewards.network/affiliate-software/rewardful-alternative)

## Guides

| | |
|---|---|
| [Stripe setup](docs/guides/stripe-setup.md) | restricted key permissions and webhook events |
| [Tracking and domains](docs/guides/tracking-and-domains.md) | the snippet, short links, passing the click id to Stripe, the Safari cookie caveat |
| [Connect the App Store](docs/guides/connect-app-store.md) | one App Store Connect key: verify purchases, products, offers and notifications |
| [Connect Google Play](docs/guides/connect-google-play.md) | the service account (one Cloud Shell script) and its Play Console permissions |
| [Products and store offers](docs/guides/products-and-store-offers.md) | importing Stripe, App Store and Google Play products; one customer discount set up in every store |
| [Payouts and webhooks](docs/guides/payouts-and-webhooks.md) | PayPal and Wise API payouts, CSV payouts and `payout.confirmed` |
| [Web integration](https://betterrewards.network/docs/install-tracking) | the snippet and Stripe Checkout for Next.js, TanStack Start, React Router, Nuxt, SvelteKit, Astro, Express and Hono |
| [Mobile apps](https://betterrewards.network/docs/integrate-expo) | Expo, App Store, Google Play and RevenueCat |
| [Sample apps](https://github.com/betterrewards/betterrewards-samples) | Next.js and Expo apps with a program built in, one for each payment provider |
| [Deploy on Vercel](docs/guides/deploy-vercel.md) | the button, or by hand; what Hobby and Pro change |
| [Deploy on Cloudflare](docs/guides/deploy-cloudflare.md) | the button, or by hand; Hyperdrive and Email Service |
| [Admin API](docs/guides/admin-api.md) | tokens, the `/api/v1` endpoints, change webhooks, partner applications, OIDC sign-in |
| [Importing partners](docs/guides/import-partners.md) | bringing partners, their codes and their existing customers over from another tool, from Affonso, Rewardful or Tolt directly, or by CSV |
| [Risk hints](docs/guides/risk-hints.md) | what is checked before you approve or pay someone, and what is stored |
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
pnpm dev:all                       # app + worker together; notification emails, automatic
                                   # commission approvals and payout batches run in the worker,
                                   # so `pnpm dev` alone leaves them queued (mailpit shows nothing)
pnpm test                          # set TEST_DATABASE_URL to include the Postgres tests
pnpm lint                          # oxlint (type-aware) + oxfmt --check
pnpm verify                        # typecheck + lint + test: run before a pull request
pnpm test:e2e                      # the browser suite on a fresh Docker stack
pnpm build
```

How each test layer works, and the sandbox runs against every provider, is in
[TESTING.md](TESTING.md).

| Path | Contents |
|---|---|
| `apps/app` | TanStack Start: admin UI, partner portal, API, billing and payout webhooks, tracking routes; built for Node (Docker), Vercel (`BR_TARGET=vercel`) or as a Cloudflare Worker (`BR_TARGET=cloudflare`) |
| `apps/worker` | Background jobs and `migrate` (same Docker image, `node worker/index.mjs`) |
| `packages/core` | Commission rules, ledger, attribution, payouts: pure TypeScript, no framework imports |
| `packages/sdk` | Shared attribution constants: cookie and parameter names, the click id format |
| `plugins/clients` | The browser snippet (`/v1/br.js`, about 3 KB gzipped) and the Expo SDK |
| `plugins/billing` | One package per provider. App Store, Google Play and RevenueCat: verifying purchases and normalizing events; Paddle, Polar, Creem and Dodo Payments: webhook signatures, payload types and the checkout referral fields; Standard Webhooks verification; Stripe: the reference for the customer's side (not published) |
| `plugins/imports` | One package per affiliate platform partners and customers can be imported from: Affonso, Rewardful, Tolt |
| `e2e/` | Playwright suites against the Docker image: the merge-gate app suite, and sandbox runs for each billing provider and payout rail |
| `docs/` | Architecture, guides, product docs, decisions |

## Community

Questions, ideas and setups to share: join us on [Discord](https://discord.gg/9G6wgVFAWC).

## Contributing and security

Issues and pull requests are welcome: start with [CONTRIBUTING.md](CONTRIBUTING.md). Please
report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). The bundled fonts (Instrument Sans, Inter, IBM Plex Mono in `apps/app/public/fonts`) are
licensed under the SIL Open Font License 1.1; their license texts are next to the font files.
