# Deploy on Cloudflare

betterrewards runs with Docker (`docker compose`, the reference deployment), on
[Vercel](deploy-vercel.md) or as a Cloudflare Worker. All three are built from the same code and
use the same Postgres schema, so you can move between them with `pg_dump` and `pg_restore`.

| | Docker | Cloudflare |
|---|---|---|
| Web app and API | `app` container (Node) | the Worker |
| Background jobs | `worker` container, always running | the same Worker: right after each request that queued work, and a 6-hourly cron trigger (`0 */6 * * *`) so serverless Postgres (Neon) can auto-suspend when idle |
| Postgres | bundled container, or any Postgres | Neon (recommended: its `-pooler` connection string as the `DATABASE_URL` secret), or any Postgres through Hyperdrive |
| Email | SMTP or Resend | Cloudflare Email Service or Resend |
| HTTPS and domains | the Caddy profile | Cloudflare custom domains |
| Migrations, owner | `docker compose exec worker …` | the same commands, run from your machine |

Jobs use the same pg-boss queues, handlers, schedules (`*_CRON`) and retries in both. All default
schedules align to the 6-hour UTC grid (`00:00, 06:00, 12:00, 18:00`) to match the 6-hourly trigger
and let Neon scale to zero between ticks; request-triggered jobs (Stripe events, notifications,
initial outbound webhook deliveries) still run immediately after the response. If one of them fails,
it is retried at the next tick, up to 6 hours later; Docker's worker retries on time.

## One click

<a href="https://deploy.workers.cloudflare.com/?url=https://github.com/betterrewards/betterrewards"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare" height="32"></a>

The button copies the repository to your GitHub account and deploys it with Workers Builds. It
uses `wrangler.jsonc` at the repository root: Cloudflare's button asks for the secrets below only
in Wrangler repositories. Have ready:

- a Postgres database, e.g. a free [Neon](https://neon.tech) project, and its **pooled**
  connection string (`-pooler` in the host) ending in `?sslmode=require` (drop
  `&channel_binding=require` if present) for `DATABASE_URL`;
- `AUTH_SECRET`: `openssl rand -base64 32`. Keep a copy;
- `OWNER_EMAIL`: your address. Your first sign-in makes you the owner;
- `EMAIL_FROM`: the sender of sign-in emails, on a domain you onboard in Cloudflare Email Service
  (Compute → Email Service → Email Sending → Onboard Domain), before or right after deploying.

Then open the `workers.dev` address and sign in with `OWNER_EMAIL`. The first request creates the
database tables and job queues, so it takes a few seconds (longer when the database is far away).
Each request closes its database connections, so Neon can scale to zero between uses.

**Your own domain** needs no code change: Workers → your Worker → Settings → Domains & Routes →
Add → Custom domain, e.g. `rewards.example.com`, then open the app there once. The app uses the
address it is opened at, and from then on emails and the short-link domain use your domain
rather than `workers.dev`. Other settings, such as `TRACKING_DOMAIN` (add it as a second custom
domain) or `GOOGLE_CLIENT_ID`, go under Settings → Variables and Secrets: deploys keep them.
Add the domain before the Stripe step if you can, so Stripe's webhook goes to it. Added later,
save the Stripe key again (Integrations → Stripe) and the webhook moves to your domain.

The rest of this guide sets up the same by hand, with Cloudflare's `cf` CLI.

## What you need

- A Cloudflare account on **Workers Paid**. The Free plan allows 10 ms of CPU per request,
  which is not enough to render the dashboard.
- Your domain on Cloudflare (for the custom domain and, optionally, Email Service).
- A [Neon](https://neon.tech) project (any Postgres reachable from the internet works).
- This repository, with Node 24 and pnpm 11, for building, migrating and deploying.

All commands below run from the repository root unless noted. Cloudflare's CLI, `cf`, is a
dependency of `apps/app`; run it from `apps/app` with `npx cf …`. Sign in once with
`npx cf auth login`.

## 1. Database

Create a Neon project. Its connection strings look like
`postgres://user:password@ep-….neon.tech/neondb?sslmode=require`; the commands below take the
**direct** one (no `-pooler` in the host).

The Worker creates or updates the tables and job queues itself on the first request after each
deploy, and an `OWNER_EMAIL` secret (step 3) makes your first sign-in the owner. To do both from
a terminal instead:

```sh
pnpm install
DATABASE_URL='postgres://…?sslmode=require' pnpm db:migrate
DATABASE_URL='postgres://…?sslmode=require' pnpm create-owner you@example.com
```

`db:migrate` is the same `migrate` command docker compose runs.

## 2. Configuration

```sh
cd apps/app
cp cloudflare.config.example.ts cloudflare.config.ts   # git-ignored
```

In `cloudflare.config.ts`:

- `domains`: your dashboard host as a custom domain. Add the short-link host too if you set
  `TRACKING_DOMAIN` (see [Tracking and domains](tracking-and-domains.md)).
- `env.APP_URL`: optional. Without it the app uses the address it is opened at, preferring your
  custom domain over `workers.dev`. Set it, e.g. `bindings.text("https://rewards.example.com")`,
  to pin the address.
- `env.EMAIL_FROM` and the email option below.

Every setting from `.env.example` works as a plain value (`bindings.text(…)` in `env`) or a
secret (step 3). Deploys replace plain values with the ones in this file and keep secrets.
`TRUST_PROXY` defaults to `cloudflare` (the client IP comes from `CF-Connecting-IP`).

### Database connection

Choose one:

- **Neon `-pooler` directly (recommended for Neon scale-to-zero):** copy Neon's **pooled**
  connection string (the host contains `-pooler`), keep `?sslmode=require` (drop
  `&channel_binding=require` if present, because Cloudflare Workers sockets do not expose peer
  certificates for SCRAM channel binding) and store it as the `DATABASE_URL` secret in step 3.
  Every request closes its pool on completion, so Neon auto-suspends cleanly after 5 minutes (or
  1 minute on paid plans), with no 10-minute Hyperdrive idle hold.
- **Hyperdrive (best for self-hosted / RDS Postgres, or lowest warm latency):** in the dashboard,
  Storage & databases → Hyperdrive → Create, with the database's connection string and caching
  **disabled**. Put its id in the `HYPERDRIVE` binding of `cloudflare.config.ts` (uncomment it)
  and skip `DATABASE_URL`. Keep caching off: Hyperdrive would otherwise answer reads from a
  cache for up to a minute, and betterrewards relies on reading what it just wrote (sign-in, rate
  limits, balances). With caching on, the app answers with a page explaining how to turn it off
  (`npx cf hyperdrive edit <hyperdrive-id> --caching-disabled`).

### Email

Sign-in is by magic link, so email is required. Pick one:

- **Cloudflare Email Service**: in the dashboard, Compute → Email Service → Email Sending →
  Onboard Domain, for the domain of `EMAIL_FROM`. Keep the `EMAIL` binding and
  `EMAIL_TRANSPORT` `cloudflare`.
- **Resend**: verify your domain at [resend.com](https://resend.com), set `EMAIL_TRANSPORT` to
  `resend`, remove the `EMAIL` binding, and add the API key as a secret (below). Resend also
  works in Docker.

## 3. Secrets

Put the secrets in a file next to the config, `apps/app/.secrets.env` (git-ignored); the deploy
in step 4 uploads them with the Worker:

```sh
# openssl rand -base64 32
AUTH_SECRET=
# Neon's -pooler URL (?sslmode=require), unless you use Hyperdrive
DATABASE_URL=
# or use create-owner, step 1
OWNER_EMAIL=
# only with EMAIL_TRANSPORT=resend
# RESEND_API_KEY=
```

Later deploys keep them. To change one, deploy again with the file, or use the dashboard
(Workers → betterrewards → Settings → Variables and Secrets).

Billing and payout providers (Stripe, Paddle, Polar, Creem, Dodo Payments, Waffo Pancake, App
Store, Google Play, RevenueCat, PayPal, Wise) are usually connected in the setup wizard after signing in, stored
encrypted as in Docker. To manage
them as secrets instead, set the same variables as in `.env.example`: for example
`STRIPE_API_KEY` and `STRIPE_WEBHOOK_SECRET` (or `PADDLE_API_KEY`, `POLAR_ACCESS_TOKEN`,
`CREEM_API_KEY`, `DODO_API_KEY` and their `…_WEBHOOK_SECRET`), `WAFFO_PRIVATE_KEY`, `APP_STORE_PRIVATE_KEY`,
`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, `REVENUECAT_WEBHOOK_SECRET`, `PAYPAL_CLIENT_SECRET`,
`WISE_API_TOKEN` and `WISE_SCA_PRIVATE_KEY` as secrets, their ids and modes as variables. The same
goes for `GOOGLE_CLIENT_SECRET`, `OIDC_CLIENT_SECRET` and `ADMIN_API_TOKEN` if you use them.

Keep `AUTH_SECRET` safe and stable: changing it signs everyone out and makes stored payout
details and Stripe credentials unreadable.

## 4. Deploy

```sh
pnpm --filter @betterrewards/app deploy:cf --secrets-file .secrets.env   # the first time
pnpm --filter @betterrewards/app deploy:cf                               # afterwards
```

This builds the Worker (`BR_TARGET=cloudflare`) into `apps/app/.cloudflare/output` and runs
`cf deploy --prebuilt`.
Open your domain, sign in with the owner email and follow the setup steps. The Stripe step creates
the webhook endpoint at `https://<your domain>/api/webhooks/billing/stripe` for you.

Logs: `npx cf observability tail --worker betterrewards`, or Workers → betterrewards → Logs in
the dashboard. A cron tick that
did something logs `[jobs] tick: …`.

## Updating

```sh
git pull && pnpm install
pnpm --filter @betterrewards/app deploy:cf      # the first request applies new migrations
```

With the button, sync your copy on GitHub instead: Workers Builds deploys it.

### From a deployment before December 2026

This guide used to deploy with Wrangler, and the button through Hyperdrive. Before you update:

- **By hand** (`apps/app/wrangler.jsonc`): the build stops with a message until you move to
  `cloudflare.config.ts`. Copy `cloudflare.config.example.ts` to `cloudflare.config.ts` and carry
  your settings over by hand: name, `domains` (your `routes`), `env` (your `vars`, plus
  `HYPERDRIVE` with your id if you use Hyperdrive) and the cron trigger. Do not rely on
  `npx cf migrate` here: for this app it drops bindings and triggers. Then delete
  `wrangler.jsonc` and deploy with `pnpm --filter @betterrewards/app deploy:cf`. Secrets stay.
  Variables you added only in the dashboard do not: add them to `cloudflare.config.ts` or as
  secrets.
- **With the button**: nothing moves to `cf`, and the build and deploy commands stay the same. The
  root `wrangler.jsonc` no longer has Hyperdrive, though: before you sync your copy, add your
  database's **pooled** connection string as the `DATABASE_URL` secret (Neon: the `-pooler` host),
  or keep the `hyperdrive` block in your copy's `wrangler.jsonc`.

## Local development on the Workers runtime

`pnpm dev` runs the Node build. To run the Worker build locally (workerd), against the Postgres
of docker compose:

```sh
docker compose up -d postgres
DATABASE_URL=postgres://betterrewards:betterrewards@localhost:5432/betterrewards pnpm db:migrate
cd apps/app
cp cloudflare.config.example.ts cloudflare.config.ts   # if you have none yet
cat > .dev.vars <<EOF
DATABASE_URL=postgres://betterrewards:betterrewards@localhost:5432/betterrewards
AUTH_SECRET=$(openssl rand -base64 32)
EOF
pnpm dev:cf
```

Every `.dev.vars` entry reaches the Worker. With `EMAIL_TRANSPORT=cloudflare`, emails are printed
to the console instead of sent; Hyperdrive, if you use it, connects to its `dev.connectionString`.
Run the cron tick by hand with
`curl "http://localhost:3000/cdn-cgi/local/scheduled?cron=0+*/6+*+*+*"`.

## Moving between Docker and Cloudflare

The database is the same. Copy it with `pg_dump` and `pg_restore`, use the same `AUTH_SECRET`,
and point `APP_URL` at the new deployment. Run only one set of background jobs at a time.

You can also split the two: serve the app from Cloudflare and keep a Docker `worker` container
on your own server for background jobs. Remove `triggers` from `cloudflare.config.ts` in that
case.
