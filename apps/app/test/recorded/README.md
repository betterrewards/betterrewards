# Recorded provider webhooks

Hand-written webhook payloads in the other tests only show that the code matches our reading of
a provider's docs. The fixtures here are recorded from real provider sandboxes, so replaying them
shows the code handles what the provider actually sends: which transaction a refund names, the
price of a trial, the order events arrive in.

## What a fixture holds

`apps/app/test/fixtures/recorded/*.json.gz`, written by `record.ts` at the end of a live run:

- every webhook delivery the instance received, with its arrival time (recorded by
  `scripts/e2e-record/proxy.mjs` in front of the instance; headers are not kept)
- the setup tables of the live database (programs, partners, codes, clicks…), credentials removed
- for Stripe, the API reads that processing made, recorded from the live API
- for Google Play, the Play Developer API reads made for each notification, recorded when it
  arrived: a notification carries only a purchase token, and the purchase it points at changes
  as it renews, so a replay is answered with the state recorded by the delivery's time
- the live run's referrals and commissions for the partners in scope: the expected result

## What the replay checks

`recorded-billing.test.ts` runs the deliveries through the real intake and processing in a fresh
database, with the approval job run at each delivery's time, and expects the live ledger:

1. in the recorded order
2. with every event delivered twice
3. shuffled within bursts (events received less than 5 seconds apart), with duplicates: no
   provider orders its deliveries

Failed deliveries are retried as the queue (Stripe) or the provider's redelivery (RevenueCat,
Pub/Sub) would.

## Recording a fixture

The Stripe and RevenueCat end-to-end workflows record one on every run and upload it as the
`stripe-replay-fixture` / `revenuecat-replay-fixture` artifact. The recorder replays it once in
the recorded order and fails the run when that does not reach the live ledger. To add or refresh
a fixture, download the artifact and commit the file here. Re-record the Stripe fixture after a
`stripe` SDK upgrade: its API reads are matched by exact request.

Locally: `RECORD_FIXTURE=<path>.json.gz scripts/e2e-stripe/ci.sh` (or `scripts/e2e-revenuecat/ci.sh`).

Google Play needs purchases made on a device: run the Google Play workflow with the
`lifecycle` task (RTDN) or the `reconcile` task (no Pub/Sub: the app's report and the
reconciliation job), and while it waits, buy a monthly subscription in the app as a license
tester (for `lifecycle`, then upgrade it). The run learns the purchase from the app's RTDN
notifications on an end-to-end Pub/Sub pull subscription (`GOOGLE_PLAY_RTDN_SUBSCRIPTION`) and
takes it through renewal and a refund with revoke; the fixture is the
`google-play-replay-fixture` artifact.

Apple App Store IAP also records real TestFlight purchases on a device: run the Apple IAP workflow
with the `lifecycle` task (or `followup` later), subscribe in TestFlight, then upgrade, downgrade,
and turn off auto-renew while the run follows Notification History; the fixture is uploaded as the
`apple-replay-fixture` artifact.
