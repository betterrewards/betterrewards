# Deploy on Cloudflare

betterrewards runs with Docker (`docker compose`, the reference deployment), on
[Vercel](deploy-vercel.md) or as a Cloudflare Worker. All three are built from the same code and
use the same Postgres schema, so you can move between them with `pg_dump` and `pg_restore`.

| | Docker | Cloudflare |
|---|---|---|
| Web app and API | `app` container (Node) | the Worker |
| Background jobs | `worker` container, always running | the same Worker: right after each request that queued work, and a 6-hourly cron trigger (`0 */6 * * *`) so serverless Postgres (Neon) can auto-suspend when idle |
| Postgres | bundled container, or any Postgres | Neon (recommended, direct `-pooler` via `DATABASE_URL` secret to avoid Hyperdrive idle keepalive), or any Postgres through Hyperdrive |
| Email | SMTP or Resend | Cloudflare Email Service or Resend |
| HTTPS and domains | the Caddy profile | Cloudflare custom domains |
| Migrations, owner | `docker compose exec worker …` | the same commands, run from your machine |

Jobs use the same pg-boss queues, handlers, schedules (`*_CRON`) and retries in both. All default
schedules align to the 6-hour UTC grid (`00:00, 06:00, 12:00, 18:00`) to match the 6-hourly trigger
and let Neon scale to zero between ticks; request-triggered jobs (Stripe events, notifications,
initial outbound webhook deliveries, outbound network updates) still run immediately after the
response.

## One click

<a href="https://deploy.workers.cloudflare.com/?url=https://github.com/betterrewards/betterrewards"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare" height="32"></a>

The button copies the repository to your GitHub account and deploys it with Workers Builds,
using `wrangler.jsonc` at the repository root. Have ready:

- a Postgres database, e.g. a free [Neon](https://neon.tech) project, and its **direct**
  connection string (no `-pooler` in the host) for the Hyperdrive step;
- `AUTH_SECRET`: `openssl rand -base64 32`. Keep a copy;
- `OWNER_EMAIL`: your address. Your first sign-in makes you the owner;
- `EMAIL_FROM`: the sender of sign-in emails, on a domain you onboard in Cloudflare Email Service
  (Compute → Email Service → Email Sending → Onboard Domain), before or right after deploying.

After the deploy, **turn Hyperdrive's query caching off**:
`npx wrangler hyperdrive update <id> --caching-disabled`, or Hyperdrive → the configuration →
Settings in the dashboard. Until then the app shows a page saying so. Then open the
`workers.dev` address and sign in with `OWNER_EMAIL`. The first request creates the database
tables and job queues, so it takes a few seconds (longer when the database is far away).

> **Minimizing Neon compute hours:** Hyperdrive keeps pooled connections open to Postgres for 10
> minutes after the last query, which extends each Neon wake-up from ~5 minutes to ~15 minutes. If
> you use Neon and want the lowest possible compute usage, switch to Neon's built-in PgBouncer
> (`-pooler`) connection string directly instead of Hyperdrive: put the pooled URL (with
> `?sslmode=require`, without `channel_binding=require`) in a Worker secret named `DATABASE_URL`
> and remove the `hyperdrive` block from `wrangler.jsonc`. See step 2 below.

**Your own domain** needs no code change: Workers → your Worker → Settings → Domains & Routes →
Add → Custom domain, e.g. `rewards.example.com`, then open the app there once. The app uses the
address it is opened at, and from then on emails and the short-link domain use your domain
rather than `workers.dev`. Other settings, such as `TRACKING_DOMAIN` (add it as a second custom
domain) or `GOOGLE_CLIENT_ID`, go under Settings → Variables and Secrets; deploys keep them.
Add the domain before the Stripe step if you can, so Stripe's webhook goes to it. Added later,
save the Stripe key again (Integrations → Stripe) and the webhook moves to your domain.

The rest of this guide sets up the same by hand.

## What you need

- A Cloudflare account on **Workers Paid**. The Free plan allows 10 ms of CPU per request,
  which is not enough to render the dashboard.
- Your domain on Cloudflare (for the custom domain and, optionally, Email Service).
- A [Neon](https://neon.tech) project (any Postgres reachable from the internet works).
- This repository, with Node 24 and pnpm 11, for building, migrating and deploying.

All commands below run from the repository root unless noted. `wrangler` is a dependency of
`apps/app`; run it as `pnpm --filter @betterrewards/app exec wrangler …` or from `apps/app`
with `npx wrangler …`. Sign in once with `npx wrangler login`.

## 1. Database

Create a Neon project and copy its **direct** connection string (not the `-pooler` host:
Hyperdrive does the pooling). It looks like
`postgres://user:password@ep-….neon.tech/neondb?sslmode=require`.

The Worker creates or updates the tables and job queues itself on the first request after each
deploy, and an `OWNER_EMAIL` secret (step 4) makes your first sign-in the owner. To do both from
a terminal instead:

```sh
pnpm install
DATABASE_URL='postgres://…?sslmode=require' pnpm db:migrate
DATABASE_URL='postgres://…?sslmode=require' pnpm create-owner you@example.com
```

`db:migrate` is the same `migrate` command docker compose runs.

## 2. Database connection (Neon `-pooler` or Hyperdrive)

Choose one:

- **Option A — Neon `-pooler` directly (recommended for Neon scale-to-zero):** copy Neon's
  **pooled** connection string (the host contains `-pooler`), keep `?sslmode=require` (drop
  `&channel_binding=require` if present, because Cloudflare Workers sockets do not expose peer
  certificates for SCRAM channel binding), store it as the `DATABASE_URL` secret in step 4, and
  remove the `hyperdrive` block from `wrangler.jsonc`. Every request closes its pool on completion,
  so Neon auto-suspends cleanly after 5 minutes (or 1 minute on paid plans) with no 10-minute
  Hyperdrive idle hold.
- **Option B — Hyperdrive (best for self-hosted / RDS Postgres, or lowest warm latency):**

```sh
cd apps/app
npx wrangler hyperdrive create betterrewards --connection-string='postgres://…?sslmode=require' \
  --caching-disabled
```

Note the id it prints and put it in `hyperdrive[0].id`. Keep caching off: Hyperdrive would
otherwise answer reads from a cache for up to a minute, and betterrewards relies on reading what
it just wrote (sign-in, rate limits, balances). With caching on, the app answers with a page
explaining how to turn it off.

## 3. Configuration

```sh
cp wrangler.example.jsonc wrangler.jsonc   # in apps/app; wrangler.jsonc is git-ignored
```

In `wrangler.jsonc`:

- `hyperdrive[0].id`: the id from step 2.
- `vars.APP_URL`: optional. Without it the app uses the address it is opened at, preferring
  your custom domain over `workers.dev`. Set it, e.g. `https://rewards.example.com`, to pin the
  address.
- `routes`: the same host as a custom domain. Add the short-link host too if you set
  `TRACKING_DOMAIN` (see [Tracking and domains](tracking-and-domains.md)).
- `vars.EMAIL_FROM` and the email option below.

Every setting from `.env.example` works as a var (plain values) or a secret. `TRUST_PROXY`
defaults to `cloudflare` (the client IP comes from `CF-Connecting-IP`).

### Email

Sign-in is by magic link, so email is required. Pick one:

- **Cloudflare Email Service**: in the dashboard, Compute → Email Service → Email Sending →
  Onboard Domain, for the domain of `EMAIL_FROM`. Keep the `send_email` block and
  `EMAIL_TRANSPORT=cloudflare`.
- **Resend**: verify your domain at [resend.com](https://resend.com), set
  `EMAIL_TRANSPORT=resend`, remove the `send_email` block, and add the API key as a secret
  (below). Resend also works in Docker.

## 4. Secrets

```sh
cd apps/app
openssl rand -base64 32 | npx wrangler secret put AUTH_SECRET
npx wrangler secret put DATABASE_URL            # Option A: Neon -pooler URL (?sslmode=require)
npx wrangler secret put OWNER_EMAIL             # or use create-owner, step 1
npx wrangler secret put RESEND_API_KEY          # only with EMAIL_TRANSPORT=resend
```

Billing and payout providers (Stripe, Paddle, Polar, Creem, Dodo Payments, App Store, Google
Play, RevenueCat, PayPal, Wise) are usually connected in the setup wizard after signing in, stored
encrypted as in Docker. To manage
them as secrets instead, set the same variables as in `.env.example`: for example
`STRIPE_API_KEY` and `STRIPE_WEBHOOK_SECRET` (or `PADDLE_API_KEY`, `POLAR_ACCESS_TOKEN`,
`CREEM_API_KEY`, `DODO_API_KEY` and their `…_WEBHOOK_SECRET`), `APP_STORE_PRIVATE_KEY`,
`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, `REVENUECAT_WEBHOOK_SECRET`, `PAYPAL_CLIENT_SECRET`,
`WISE_API_TOKEN` and `WISE_SCA_PRIVATE_KEY` as secrets, their ids and modes as variables. The same
goes for `GOOGLE_CLIENT_SECRET` and `NETWORK_PRIVATE_KEY` if you use them.

Keep `AUTH_SECRET` safe and stable: changing it signs everyone out and makes stored payout
details and Stripe credentials unreadable.

## 5. Deploy

```sh
pnpm --filter @betterrewards/app deploy:cf
```

This builds the Worker (`BR_TARGET=cloudflare`) into `apps/app/dist` and runs `wrangler deploy`.
Open your domain, sign in with the owner email and follow the setup steps. The Stripe step creates
the webhook endpoint at `https://<your domain>/api/webhooks/billing/stripe` for you.

Logs: `npx wrangler tail`, or Workers → betterrewards → Logs in the dashboard. A cron tick that
did something logs `[jobs] tick: …`.

## Updating

```sh
git pull && pnpm install
pnpm --filter @betterrewards/app deploy:cf      # the first request applies new migrations
```

With the button, sync your copy on GitHub instead: Workers Builds deploys it.

## Local development on the Workers runtime

`pnpm dev` runs the Node build. To run the Worker build locally (workerd), against the Postgres
of docker compose:

```sh
docker compose up -d postgres
DATABASE_URL=postgres://betterrewards:betterrewards@localhost:5432/betterrewards pnpm db:migrate
cd apps/app
cp wrangler.example.jsonc wrangler.jsonc       # localConnectionString already points there
echo "AUTH_SECRET=$(openssl rand -base64 32)" > .dev.vars
pnpm dev:cf
```

Hyperdrive uses `localConnectionString`; with `EMAIL_TRANSPORT=cloudflare`, emails are printed
to the console instead of sent. Run the cron tick by hand with
`curl "http://localhost:3000/cdn-cgi/handler/scheduled?cron=0+*/6+*+*+*"`.

## Moving between Docker and Cloudflare

The database is the same. Copy it with `pg_dump` and `pg_restore`, use the same `AUTH_SECRET`,
and point `APP_URL` at the new deployment. Run only one set of background jobs at a time.

You can also split the two: serve the app from Cloudflare and keep a Docker `worker` container
on your own server for background jobs. Remove `triggers` from `wrangler.jsonc` in that case.
