# `@betterrewards/app-store`

Attribution helpers and App Store Server API types for native iOS **StoreKit 2** purchases backed
by a self-hosted [betterrewards](../../../README.md) instance.

## How it works

1. On purchase, pass `appAccountToken`: the click id converted losslessly to a UUID, or your own
   user UUID (then report it as `externalAccountId`, bound to the click id).
2. Report the transaction to `POST /api/track/conversion` with `{ platform: "ios", transactionId }`
   (`reportConversion` in `@betterrewards/expo`). The instance fetches the Apple-signed transaction
   with **Get Transaction Info**, verifies the JWS against Apple Root CA G3 / G2 and books the
   commission (`paymentKey = apple:<transactionId>`). It never trusts amounts from the client.
3. Every 12 hours (`APP_STORE_SYNC_CRON`, or **Sync history now**), the instance reads
   **Get Notification History** to reconcile renewals (`DID_RENEW`), refunds and revocations
   (`REFUND` / `REVOKE`, reversing pending commissions; `REFUND_REVERSED` restores a reversed
   commission) and expirations. Your own App Store Server Notification URL stays as it is; an
   optional real-time V2 webhook at `/api/webhooks/billing/app_store` is also supported.

Referred subscribers get their discount from a second subscription product (a "referral
product") whose introductory offer is the program's discount, returned to the paywall per product
in `mobileOffers.apple` (and as `mobileOffers.appStoreOfferId` when there is one). No offer signing
is involved. Setup: <https://betterrewards.network/docs/connect-app-store>.

## App Store Connect API

`createAppStoreConnectClient` talks to `api.appstoreconnect.apple.com` with an App Store Connect
API **Team key** (App Manager role; In-App Purchase keys are not accepted there). The instance
uses that one key for the App Store Server API too (`createAppleAppStoreClient`). The client also
lists the apps a key can see and reads an app's App Store Server Notifications URLs (read only:
the instance never changes them). The instance uses it to
import the app's subscriptions (group, billing period, current price per territory) and to
create and delete the Pay As You Go introductory offers that carry a program's discount on its
referral products, one territory per offer at the nearest lower price point. It never deletes
introductory offers it did not create. See
[Products and store offers](../../../docs/guides/products-and-store-offers.md).
