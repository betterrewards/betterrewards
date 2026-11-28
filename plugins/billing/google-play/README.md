# `@betterrewards/google-play`

Attribution helpers and RTDN event classifiers for native Android **Google Play Billing** and **Real-Time Developer Notifications (Cloud Pub/Sub)** backed by a self-hosted [betterrewards](../../../README.md) instance.

## How it works

1. On purchase, pass `obfuscatedAccountId` (≤ 64 characters) carrying the `betterrewards_referral` or a bound account token.
2. Google pushes Real-Time Developer Notifications (RTDN) over Cloud Pub/Sub; the worker fetches the verified purchase/order via the Google Play Developer API (`purchases.subscriptionsv2.get` / `purchases.products.get`).
3. Renewals increment the Google order id (`GPA.xxx..0`, `..1`) and map to `paymentKey = gplay:<orderId>`; `SUBSCRIPTION_REVOKED` and `voidedpurchases.list` map to ledger reversals.
