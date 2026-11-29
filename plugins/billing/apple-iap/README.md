# `@betterrewards/apple-iap`

Attribution helpers and webhook event types for native iOS **StoreKit 2** and **App Store Server Notifications V2** backed by a self-hosted [betterrewards](../../../README.md) instance.

## How it works

1. On purchase, pass a deterministic UUID `appAccountToken` (or your own user UUID) and report the transaction via `POST /api/track/conversion` (`@betterrewards/expo` `reportConversion`).
2. Apple includes `appAccountToken`, `originalTransactionId`, `transactionId`, `price` (milliunits), and `currency` in every signed App Store Server Notification V2 payload.
3. `SUBSCRIBED` / `DID_RENEW` map to earnings (`paymentKey = apple:<transactionId>`); `REFUND` / `REVOKE` map to ledger reversals.
