# Decisions

Short records of the decisions that shape betterrewards.

| # | Decision | Why |
|---|---|---|
| 1 | **One instance = one business.** No multi-tenancy, no marketplace. Connects to the owner's own Stripe, App Store, Google Play and/or RevenueCat accounts. | A self-hosted companion is simpler and safer; the hosted network is a separate product. |
| 2 | **No money flows through betterrewards.** Manual payouts (CSV / PayPal upload file + mark paid) are always available, and PayPal Payouts / Wise Business are optional built-in adapters using the owner's own credentials. Paying sends a signed `payout.confirmed` webhook. | Holding funds brings licensing, accounting and trust problems a self-hosted tool should not have. |
| 3 | **Revenue comes from verified billing providers on the owner's accounts** (Stripe webhooks, Apple App Store Server API / V2 notifications, Google Play Developer API / RTDN, RevenueCat webhooks). Client-supplied payment amounts are never trusted. | Billing providers are the source of truth for payments, refunds and disputes. |
| 4 | **The restricted key may have Coupons and Promotion codes: Write** (everything else Read), so the instance can create the program coupon and a promotion code per partner. Without Write, attribution falls back to links. | Self-hosted, so the owner controls the key; codes attribute even without cookies. |
| 5 | **Refunds and chargebacks only affect commissions that are still pending.** After the hold period, a commission is final. | Partners get certainty after the hold period; the owner chooses the hold length. |
| 6 | **The ledger is append-only** with forward-only states, enforced by database triggers; corrections are new entries. | Auditability of what is owed and paid. |
| 7 | **Server-issued click ids** stored in Postgres replace signed tokens. The SDK writes the id into Stripe at signup or checkout. | The instance records the click time, so attribution windows are enforced server-side. Renewals attribute through the referral, without cookies. |
| 8 | **Postgres only:** Drizzle for data, pg-boss for jobs, a Postgres `AnalyticsStore` for clicks, built-in signed webhooks. | One dependency to run and back up. pg-boss has cron schedules, retries with backoff and singleton keys, and needs no second migration system. |
| 9 | **TanStack Start server routes for the API**, no Hono. One Docker image runs the app, the worker and migrations. | Fewer moving parts; the UI and API share types. |
| 10 | **Sign-in by email magic link (SMTP, Resend or Cloudflare Email Service) or Google**, no passwords. The owner is set with `create-owner <email>` (`--replace` hands it over), or by `OWNER_EMAIL`: the first sign-in with that address becomes the owner while the instance has none. | Passwordless sign-in for partners. Ownership is set by whoever runs the server, never "first sign-up wins". |
| 11 | **Optional network integration is off by default** (connected via one-click OAuth2 PKCE or `NETWORK_PRIVATE_KEY`). Uses the versioned `/v1` wire protocol with Ed25519-signed requests and aggregate-only reports. | The instance must work fully on its own and never leak customer or payout data. |
| 12 | **MIT license.** | Permissive, so anyone can run, change and host it. |
| 14 | **Store offers are written only with keys the owner adds for it, and only where the program picked products.** Google Play offers are developer-determined; App Store discounts are introductory offers on a separate referral product. The instance takes down only what it created. | A discount must reach referred customers only, never every new subscriber, and the owner's own offers must stay as they are. |
| 13 | **One instance binds to one network product.** Product name, website, logo and about text are authoritative from instance Settings; the network company owns the product. | A company can run several products without sharing branding or listings between instances. |
