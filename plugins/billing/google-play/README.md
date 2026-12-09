# `@betterrewards/google-play`

Attribution helpers and Play Developer API types for native Android **Google Play Billing**
purchases backed by a self-hosted [betterrewards](../../../README.md) instance.

## How it works

1. On purchase, pass `obfuscatedAccountId` (up to 64 characters): the click id as is, or your own
   user id (then report it as `externalAccountId`, bound to the click id).
2. Report the purchase to `POST /api/track/conversion` with
   `{ platform: "android", purchaseToken }` (`productId` and `purchaseKind: "one_time"` for
   one-time products). The instance verifies it with `purchases.subscriptionsv2.get` or
   `purchases.products.get`, reads the amount actually paid with `orders.get`, and books the
   commission (`paymentKey = gplay:<orderId>`).
3. Every 12 hours (`GOOGLE_PLAY_SYNC_CRON`, or **Sync now**), the instance checks subscriptions due
   for renewal, reads `voidedpurchases.list` (the 29-day window Google retains), and checks
   `orders.get` for pending commissions so refunds without revoke (`REFUNDED`) and Play Console
   partial refunds (`PARTIALLY_REFUNDED`, reversed proportionally) are reconciled too. No Cloud
   Pub/Sub is needed; an optional Push Subscription to `/api/webhooks/billing/google_play?token=…` delivers
   Real-Time Developer Notifications in seconds.

Partner discounts use a Developer-Determined Offer per program and base plan, returned to the
paywall per base plan in `mobileOffers.googlePlay` (and as `mobileOffers.googlePlayOfferId` when
there is one). Setup: <https://betterrewards.network/docs/connect-google-play>.

## Catalog and offers

The same client lists the app's subscriptions and base plans (`listSubscriptions`), reads Play's
latest regions version (`getRegionsVersion`, from `pricing:convertRegionPrices`), and creates,
activates and deactivates developer-determined offers with a percentage off
(`createDiscountOffer`, `activateOffer`, `deactivateOffer`). Writing offers needs the service
account to manage the app's products and subscriptions in Play Console. See
[Products and store offers](../../../docs/guides/products-and-store-offers.md).
