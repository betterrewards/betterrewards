# Decisions

Short records of the decisions that shape betterrewards. The migration notes in
[`docs/migration/`](../migration/) have the full discussion.

| # | Decision | Why |
|---|---|---|
| 1 | **One instance = one business = one Stripe account.** No tenants, no marketplace. | A self-hosted companion is simpler and safer; the hosted network is a separate product. |
| 2 | **No money flows through betterrewards. Paying is manual:** CSV export, pay outside, mark paid. Marking paid sends a signed `payout.confirmed` notification to the owner's endpoints. Stripe Connect, PayPal or Wise would be optional adapters. (Webhook-driven payment was dropped at checkpoint 3.) | Holding funds brings licensing, accounting and trust problems a self-hosted tool should not have. |
| 3 | **Revenue comes from Stripe webhooks on the owner's account**, read with a restricted key. Signatures are verified on the raw body; each event id is stored once. | Stripe is the source of truth for payments, refunds and disputes. |
| 4 | **The restricted key may have Coupons and Promotion codes: Write** (everything else Read), so the instance can create the program coupon and a promotion code per partner. Without Write, attribution falls back to links. | Self-hosted, so the owner controls the key; codes attribute even without cookies. (Changed from "read-only" at migration checkpoint 1.) |
| 5 | **Refunds and chargebacks only affect commissions that are still pending.** After the hold period, a commission is final. | Partners get certainty after the hold period; the owner chooses the hold length. (Kept from the predecessor, confirmed at checkpoint 1.) |
| 6 | **The ledger is append-only** with forward-only states, enforced by database triggers; corrections are new entries. | Auditability of what is owed and paid. |
| 7 | **Server-issued click ids** stored in Postgres replace signed tokens. The SDK writes the id into Stripe at signup or checkout. | The instance records the click time, so attribution windows are enforced server-side. Renewals attribute through the referral, without cookies. |
| 8 | **Postgres only:** Drizzle for data, pg-boss for jobs, a Postgres `AnalyticsStore` for clicks, built-in signed webhooks. | One dependency to run and back up. pg-boss has cron schedules, retries with backoff and singleton keys, and needs no second migration system. |
| 9 | **TanStack Start server routes for the API**, no Hono. One Docker image runs the app, the worker and migrations. | Fewer moving parts; the UI and API share types. |
| 10 | **Sign-in by email magic link (SMTP) or Google**, no passwords. The owner is set after deploying with `create-owner <email>` (`--replace` hands it over). | Passwordless sign-in for partners. Ownership needs shell access to the server, never "first sign-up wins". (Replaced the `OWNER_EMAIL` variable at checkpoint 3.) |
| 12 | **MIT license.** | Decided at checkpoint 3. |
| 11 | **Optional network integration is off by default** (`NETWORK_PRIVATE_KEY` empty). Only the `/v1` wire types exist, with Ed25519-signed requests and aggregate-only reports. | The instance must work fully on its own and never leak customer or payout data. |
