# `@betterrewards/revenuecat`

RevenueCat webhook verification and event normalization for iOS, Android, and Test Store subscriptions and one-time in-app purchases backed by [betterrewards](../../../README.md).

## How attribution works

1. On device, capture a referral link (`?via=<code>`) or code with `@betterrewards/expo` (or your own code) and pass it to RevenueCat:
   ```ts
   Purchases.setAttributes({ betterrewards_referral: clickId });
   ```
   (Or pass `revenueCat={Purchases}` to `<BetterRewardsProvider>` to sync automatically.)
2. In the RevenueCat Dashboard (**Integrations → Webhooks**), point a webhook to `https://<your-instance>/api/webhooks/revenuecat` with the `Authorization: Bearer <secret>` header shown in **Admin → Integrations → RevenueCat**.
3. RevenueCat delivers `INITIAL_PURCHASE`, `RENEWAL`, `NON_RENEWING_PURCHASE`, `CANCELLATION` (refunds), and `EXPIRATION` events across Apple App Store, Google Play, and Test Store.
