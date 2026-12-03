# `@betterrewards/apple-iap`

Attribution helpers and App Store Server API types for native iOS **StoreKit 2** purchases backed
by a self-hosted [betterrewards](../../../README.md) instance.

## How it works

1. On purchase, pass `appAccountToken`: the click id converted losslessly to a UUID, or your own
   user UUID (then report it as `externalAccountId`, bound to the click id).
2. Report the transaction to `POST /api/track/conversion` with `{ platform: "ios", transactionId }`
   (`reportConversion` in `@betterrewards/expo`). The instance fetches the Apple-signed transaction
   with **Get Transaction Info**, verifies the JWS against Apple Root CA G3 / G2 and books the
   commission (`paymentKey = apple:<transactionId>`). It never trusts amounts from the client.
3. Every 12 hours (`APPLE_IAP_SYNC_CRON`, or **Sync history now**), the instance reads
   **Get Notification History** to reconcile renewals (`DID_RENEW`), refunds and revocations
   (`REFUND` / `REVOKE`, reversing pending commissions; `REFUND_REVERSED` restores a reversed
   commission) and expirations. Your own App Store Server Notification URL stays as it is; an
   optional real-time V2 webhook at `/api/webhooks/apple` is also supported.

Referred subscribers get their discount from a second subscription product with a Pay Up Front
Introductory Offer (a "referral SKU"), returned to the paywall as `mobileOffers.appleOfferId`. No
offer signing is involved. Setup: <https://betterrewards.network/docs/connect-apple-iap>.
