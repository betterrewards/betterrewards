# Deploy on Vercel

betterrewards runs with Docker (`docker compose`, the reference deployment), on
[Cloudflare](deploy-cloudflare.md) or on Vercel. All three are built from the same code and use
the same Postgres schema, so you can move between them with `pg_dump` and `pg_restore`.

| | Docker | Vercel |
|---|---|---|
| Web app and API | `app` container | a Vercel Function (Node 24, Fluid compute) |
| Background jobs | `worker` container, always running | right after each request that queued work, and a Vercel Schedule calling `/api/cron/tick` |
| Postgres | bundled container, or any Postgres | Neon (recommended) or any Postgres reachable from the internet |
| Email | SMTP or Resend | SMTP or Resend |
| HTTPS and domains | the Caddy profile | Vercel domains |
| Migrations, owner | `docker compose exec worker …` | the same commands, run from your machine |

## Hobby or Pro

The code is the same on both plans. The differences:

| | Hobby (free) | Pro |
|---|---|---|
| Use | personal and non-commercial only ([Vercel's fair use guidelines](https://vercel.com/docs/limits/fair-use-guidelines)). Running a company's partner program is commercial use, so Hobby suits trying betterrewards out. | commercial use |
| Schedule (`BR_TICK_CRON`) | once per day (`0 6 * * *` default, may fire anywhere within the hour) | down to every minute |
| Function time | up to 300 seconds | up to 800 seconds |
| Usage | 4 hours of active CPU and 1 million invocations a month included; above that, usage is paused, not billed | billed on demand |

With the daily default (`0 6 * * *`, which works on both plans without failing Hobby deploys) nothing on the money path waits: sign-in emails, clicks, attribution, billing events and the "you earned" email all happen within the request, or right after it. What can wait up to roughly a day on Hobby:

- approving commissions after their hold period (counted in days, so it does not matter);
- preparing the batch on the payout day (you then pay by hand or in one click via PayPal / Wise);
- retries of outbound webhooks that failed (the first delivery is immediate);
- turning off the Stripe promotion codes of a program that just ended. Clicks and sales stop
  earning at the end date right away; only the customer discount lingers.

On Pro, set `BR_TICK_CRON` to `0 */6 * * *` (every 6 hours, matching the default job schedules while
letting Neon auto-suspend between ticks) or `0 * * * *` if you prefer hourly checks, then redeploy.
Avoid `* * * * *` with Neon: per-minute ticks prevent scale-to-zero.

## One click

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fbetterrewards%2Fbetterrewards&project-name=betterrewards&repository-name=betterrewards&env=AUTH_SECRET%2CCRON_SECRET%2COWNER_EMAIL%2CEMAIL_FROM%2CRESEND_API_KEY&envDefaults=%7B%22EMAIL_FROM%22%3A%22Rewards%20%3Conboarding%40resend.dev%3E%22%7D&envDescription=AUTH_SECRET%20and%20CRON_SECRET%3A%20long%20random%20values%20%28openssl%20rand%20-base64%2032%29.%20OWNER_EMAIL%3A%20you%3B%20your%20first%20sign-in%20makes%20you%20the%20owner.%20RESEND_API_KEY%3A%20from%20resend.com.%20Until%20you%20verify%20a%20domain%20there%2C%20keep%20EMAIL_FROM%20and%20use%20your%20Resend%20account%20address%20as%20OWNER_EMAIL.&envLink=https%3A%2F%2Fbetterrewards.network%2Fdocs%2Fdeploy-vercel&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%5D)

The button copies the repository to your GitHub account, creates the Vercel project with a
Neon database (`DATABASE_URL`), and asks for:

| Name | Value |
|---|---|
| `AUTH_SECRET` | `openssl rand -base64 32`. Keep a copy: changing it signs everyone out and makes stored payout details and Stripe keys unreadable |
| `CRON_SECRET` | `openssl rand -hex 32`. Lets the schedule run background jobs |
| `OWNER_EMAIL` | your address: your first sign-in makes you the owner |
| `EMAIL_FROM` | the sender of sign-in emails |
| `RESEND_API_KEY` | an API key from [Resend](https://resend.com) |

The suggested `EMAIL_FROM`, `onboarding@resend.dev`, is Resend's test sender: it only delivers
to the address you signed up to Resend with, so use that address as `OWNER_EMAIL`. Verify your
own domain at Resend before inviting partners, then change `EMAIL_FROM` (Settings →
Environment Variables) and redeploy. SMTP works too: set `SMTP_HOST`, `SMTP_PORT`,
`SMTP_USER` and `SMTP_PASSWORD` instead.

When the deployment is ready, open it and sign in with `OWNER_EMAIL`. The first request creates
the database tables and job queues, so it takes a few seconds. Then follow the setup steps on
the Overview page.

**Your own domain** needs no code change and no `APP_URL`: add it under Settings → Domains, then
redeploy (Deployments → the latest → Redeploy). The app follows the project's production
domain, your custom domain once you add one. Add it before the Stripe step if you can, so
Stripe's webhook goes to it. Added later, save the Stripe key again (Integrations → Stripe) and the
webhook moves to your domain.

The rest of this guide sets up the same by hand.

## What you need

- A Vercel account, and this repository on GitHub, GitLab or Bitbucket (or the Vercel CLI).
- A Postgres database. [Neon](https://neon.tech) has a free tier, and Vercel can create one
  for you (Storage → Create Database → Neon) and set `DATABASE_URL` on the project.
- A way to send email: an SMTP provider, or [Resend](https://resend.com).
- Node 24 and pnpm 11 on your machine, to create the schema and the owner.

## 1. Database

Create a Neon database. You get two connection strings: a pooled one (host contains
`-pooler`) for the app, and a direct one for migrations. With Vercel's Neon integration they are
`DATABASE_URL` and `DATABASE_URL_UNPOOLED`.

The first request after each deploy creates or updates the tables and job queues by itself,
and `OWNER_EMAIL` (step 3) makes your first sign-in the owner. To do both from a terminal
instead, with the **direct** connection string:

```sh
pnpm install
DATABASE_URL='postgres://…?sslmode=require' pnpm db:migrate
DATABASE_URL='postgres://…?sslmode=require' pnpm create-owner you@example.com
```

`db:migrate` is the same `migrate` command docker compose runs.

## 2. Project

In Vercel, Add New → Project and import the repository. Leave **Root Directory** at the
repository root: `vercel.json` sets the install and build commands, so leave the framework
preset and build settings as they are.

## 3. Environment variables

Settings → Environment Variables, for **Production**:

| Name | Value |
|---|---|
| `DATABASE_URL` | the pooled connection string (set by the Neon integration) |
| `APP_URL` | optional: the public address, e.g. `https://rewards.example.com`. Defaults to the project's production domain |
| `OWNER_EMAIL` | your address: your first sign-in makes you the owner (or use `create-owner`, step 1) |
| `AUTH_SECRET` | `openssl rand -base64 32`. Keep it: changing it signs everyone out and makes stored payout details and Stripe keys unreadable |
| `CRON_SECRET` | `openssl rand -hex 32`. Vercel sends it to `/api/cron/tick`; without it, background jobs only run after requests |
| `EMAIL_FROM` | e.g. `Rewards <rewards@example.com>` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | for SMTP, or: |
| `EMAIL_TRANSPORT`, `RESEND_API_KEY` | `resend` and your API key |
| `BR_TICK_CRON` | optional, Pro only: `0 */6 * * *` (or `0 * * * *`) |

Everything else in `.env.example` works the same way (`TRACKING_DOMAIN`, `GOOGLE_CLIENT_ID`,
`STRIPE_API_KEY`, …). Billing and payout providers are usually connected in the setup wizard
after signing in (stored encrypted); their variables override that when set:

| Provider | Variables |
|---|---|
| Stripe | `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET` |
| Paddle | `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET` |
| Polar | `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`, `POLAR_MODE` |
| Creem | `CREEM_API_KEY`, `CREEM_WEBHOOK_SECRET` |
| Dodo Payments | `DODO_API_KEY`, `DODO_WEBHOOK_SECRET` |
| Waffo Pancake | `WAFFO_MERCHANT_ID`, `WAFFO_PRIVATE_KEY`, `WAFFO_STORE_ID`, `WAFFO_MODE` |
| App Store | `APP_STORE_BUNDLE_ID`, `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID`, `APP_STORE_PRIVATE_KEY`, `APP_STORE_MODE` (an App Store Connect API Team key) |
| Google Play | `GOOGLE_PLAY_PACKAGE_NAME`, `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, `GOOGLE_PLAY_WEBHOOK_TOKEN`, `GOOGLE_PLAY_MODE` |
| RevenueCat | `REVENUECAT_WEBHOOK_SECRET`, `REVENUECAT_MODE` |
| PayPal payouts | `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, `PAYPAL_MODE` |
| Wise payouts | `WISE_API_TOKEN`, `WISE_PROFILE_ID`, `WISE_SCA_PRIVATE_KEY`, `WISE_SOURCE_CURRENCY`, `WISE_MODE` |
`TRUST_PROXY` defaults to `vercel` (the client IP comes from `X-Vercel-Forwarded-For`).

Preview deployments get their own schedule too. Leave `CRON_SECRET` unset for Preview (or point
Preview at a separate Neon branch) so previews never work the production queues.

## 4. Deploy and domains

Deploy. Then Settings → Domains: add your host (and `TRACKING_DOMAIN` if you use short links)
and redeploy; `APP_URL` follows the production domain unless you set it. Open your domain, sign
in with the owner email and follow the setup steps. The Stripe step creates the webhook endpoint
at `https://<your domain>/api/webhooks/billing/stripe` for you.

Check background jobs: `npx vercel schedules invoke betterrewards-jobs` runs the schedule now
(through Vercel, with the `CRON_SECRET` header), and the function logs show
`[jobs] tick: …` when there was work. `npx vercel schedules executions list betterrewards-jobs`
shows past runs.

## The same with the Vercel CLI

From the repository root, after `npx vercel login`:

```sh
npx vercel project create my-rewards
npx vercel link --yes --project my-rewards
# A free Neon database connected to the project (sets DATABASE_URL, DATABASE_URL_UNPOOLED):
npx vercel install neon --billing-plan free_v3 --meta region=iad1 --meta auth=false
# Each variable from step 3, for example:
openssl rand -base64 32 | npx vercel env add AUTH_SECRET production
npx vercel deploy --prod      # the first request sets up the database
```

`vercel deploy` uploads the working tree; `.vercelignore` keeps `.env` files and build output
out. Pick the Neon region next to your users; functions run in `iad1` unless you change the
project's function region.

## Updating

```sh
git pull
git push         # Vercel deploys; the first request applies new migrations
```

## Moving between Docker, Cloudflare and Vercel

The database is the same. Copy it with `pg_dump` and `pg_restore`, keep `AUTH_SECRET`, and point
`APP_URL` at the new deployment. Run only one set of background jobs at a time.
