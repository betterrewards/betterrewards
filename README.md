<div align="center">

<a href="https://betterrewards.network">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/wordmark-dark.svg">
    <img src=".github/assets/wordmark-light.svg" alt="BetterRewards" width="380">
  </picture>
</a>

### Open-source affiliate software for SaaS and mobile apps

Every commission starts with a payment your own billing confirmed.<br>
Every payout goes straight from you to your partner.

[Website](https://betterrewards.network) &nbsp;·&nbsp; [Docs](https://betterrewards.network/docs) &nbsp;·&nbsp; [Quickstart](#quickstart) &nbsp;·&nbsp; [Deploy](#deploy) &nbsp;·&nbsp; [Discord](https://discord.gg/9G6wgVFAWC)

[![CI](https://img.shields.io/github/actions/workflow/status/betterrewards/betterrewards/ci.yml?branch=main&style=flat&label=CI&labelColor=0a0a0b&color=52525b)](https://github.com/betterrewards/betterrewards/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-52525b?style=flat&labelColor=0a0a0b)](LICENSE)

<br>

<img src=".github/assets/owner-console.png" alt="The owner console: revenue driven, verified sales, active partners, commission accrued, revenue against commission, three applications waiting, the live program and the payouts ready to batch" width="100%">

</div>

## Why BetterRewards

An affiliate program has to answer three questions: who sent this customer, what did they really
pay, and what do you owe for it? BetterRewards answers them from your billing, in your database.

- **Payments are the proof.** A commission exists only because your payment provider, Apple or
  Google confirmed a sale. Refunds and chargebacks during the hold period reverse it.
- **The ledger cannot be rewritten.** Recorded amounts are never edited or deleted, and the database
  itself enforces it. Every commission traces back to one payment.
- **Money never passes through us.** You pay partners from your own accounts, and nobody takes a
  share of your revenue.
- **It is yours.** Your domain, your brand, one Postgres database, MIT licensed.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/how-it-works-dark.svg">
  <img src=".github/assets/how-it-works-light.svg" alt="How BetterRewards works: money flows directly from customer through your billing and bank to your partner, while BetterRewards verifies billing events and maintains an append-only ledger in your Postgres database" width="100%">
</picture>

Renewals keep counting without cookies, because the payment provider reports them. In mobile apps,
the referral travels with the store purchase itself.

## Works with

| Area | Supported |
|---|---|
| **Web billing** | [Stripe](https://betterrewards.network/docs/connect-stripe), [Paddle](https://betterrewards.network/docs/connect-paddle), [Polar](https://betterrewards.network/docs/connect-polar), [Creem](https://betterrewards.network/docs/connect-creem), [Dodo Payments](https://betterrewards.network/docs/connect-dodo), [Waffo Pancake](https://betterrewards.network/docs/connect-waffo) |
| **Mobile apps** | [App Store](https://betterrewards.network/docs/connect-app-store), [Google Play](https://betterrewards.network/docs/connect-google-play), [RevenueCat](https://betterrewards.network/docs/connect-revenuecat), [Expo](https://betterrewards.network/docs/integrate-expo) |
| **Payouts** | [PayPal](https://betterrewards.network/docs/paying-partners#pay-with-one-click), [Wise](https://betterrewards.network/docs/paying-partners#pay-with-one-click), or [by hand with a CSV](https://betterrewards.network/docs/paying-partners#pay-by-hand) |
| **Moving from** | [Affonso](https://betterrewards.network/docs/switching#2-import-partners-and-customers), [Rewardful](https://betterrewards.network/docs/switching#2-import-partners-and-customers) and [Tolt](https://betterrewards.network/docs/switching#2-import-partners-and-customers) directly, or [any other tool by CSV](https://betterrewards.network/docs/import-files) |
| **Your systems** | [Admin API](https://betterrewards.network/docs/admin-api), [signed webhooks](https://betterrewards.network/docs/webhooks#your-own-server), [Slack and Discord](https://betterrewards.network/docs/webhooks#slack-and-discord) |

## What you get

**For you.** Programs with percent or flat commissions, for the first payment, a number of months or
a customer's lifetime. Branded join pages, applications, partner groups and discount codes.
Multi-currency payout batches, analytics, an audit log, self-referral blocking and
[risk hints](docs/guides/risk-hints.md) before you pay.

**For your partners.** A portal in your brand with their links, codes and QR codes, ready-to-post
materials, live earnings and the date of the next payout. Available in English and Chinese.

<img src=".github/assets/partner-portal.png" alt="The partner portal: clicks, customers referred, earnings and payable balance, a performance chart, the next payout, links and codes, and recent commissions" width="100%">

## Quickstart

Try it on your computer. All you need is Docker.

```sh
git clone https://github.com/betterrewards/betterrewards.git && cd betterrewards
cp .env.example .env
cat >> .env <<EOF
AUTH_SECRET=$(openssl rand -base64 32)
EMAIL_FROM="Rewards <rewards@example.com>"
SMTP_HOST=mailpit
SMTP_PORT=1025
EOF
docker compose --profile dev-mail up -d
docker compose exec worker node worker/index.mjs create-owner you@example.com
```

Open http://localhost:3000 and sign in with that email. The sign-in link arrives in the test inbox
at http://localhost:8025, and a setup wizard takes it from there.

## Deploy

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fbetterrewards%2Fbetterrewards&project-name=betterrewards&repository-name=betterrewards&env=AUTH_SECRET%2CCRON_SECRET%2COWNER_EMAIL%2CEMAIL_FROM%2CRESEND_API_KEY&envDefaults=%7B%22EMAIL_FROM%22%3A%22Rewards%20%3Conboarding%40resend.dev%3E%22%7D&envDescription=AUTH_SECRET%20and%20CRON_SECRET%3A%20long%20random%20values%20%28openssl%20rand%20-base64%2032%29.%20OWNER_EMAIL%3A%20you%3B%20your%20first%20sign-in%20makes%20you%20the%20owner.%20RESEND_API_KEY%3A%20from%20resend.com.%20Until%20you%20verify%20a%20domain%20there%2C%20keep%20EMAIL_FROM%20and%20use%20your%20Resend%20account%20address%20as%20OWNER_EMAIL.&envLink=https%3A%2F%2Fbetterrewards.network%2Fdocs%2Fdeploy-vercel&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%5D)
<a href="https://deploy.workers.cloudflare.com/?url=https://github.com/betterrewards/betterrewards"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare" height="32"></a>

The buttons copy the repository to your GitHub account and deploy it, no terminal needed. Every
option runs the same code on the same Postgres schema, so you can switch later.

| Option | Good for | You need |
|---|---|---|
| [**Docker**](https://betterrewards.network/docs/deploy-docker) | your own server, everything in one place | a server and a way to send email |
| [**Vercel**](docs/guides/deploy-vercel.md) | no server to look after | a Postgres such as Neon; the Pro plan for a business |
| [**Cloudflare Workers**](docs/guides/deploy-cloudflare.md) | no server, running at the edge | Workers Paid ($5/month), a Postgres such as Neon |
| [**Hosted by us**](https://betterrewards.network/pricing) | nothing to run | an account and a card; free until a partner's first real commission |

## Documentation

- **Set up:** [your first program](https://betterrewards.network/docs/getting-started-product) ·
  [Stripe](docs/guides/stripe-setup.md) ·
  [App Store](docs/guides/connect-app-store.md) ·
  [Google Play](docs/guides/connect-google-play.md) ·
  [products and offers](docs/guides/products-and-store-offers.md)
- **Integrate:** [web frameworks](https://betterrewards.network/docs/install-tracking) ·
  [mobile apps](https://betterrewards.network/docs/integrate-expo) ·
  [tracking and domains](docs/guides/tracking-and-domains.md) ·
  [sample apps](https://github.com/betterrewards/betterrewards-samples)
- **Operate:** [payouts and webhooks](docs/guides/payouts-and-webhooks.md) ·
  [Admin API](docs/guides/admin-api.md) ·
  [importing partners](docs/guides/import-partners.md)
- **Understand:** [architecture](docs/ARCHITECTURE.md) ·
  [decisions](docs/decisions/README.md) ·
  [testing](TESTING.md)

## Community

Ask questions and share your setup on [Discord](https://discord.gg/9G6wgVFAWC). Issues and pull
requests are welcome: start with [CONTRIBUTING.md](CONTRIBUTING.md). Please report vulnerabilities
privately, as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). The bundled fonts are under the SIL Open Font License 1.1; their license texts are in
[`apps/app/public/fonts`](apps/app/public/fonts).
