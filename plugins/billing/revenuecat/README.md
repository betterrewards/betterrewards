# `@betterrewards/revenuecat`

Attribution helpers and webhook event classifiers for **RevenueCat** (unified Apple App Store + Google Play + Web Billing) backed by a self-hosted [betterrewards](../../../README.md) instance.

## Usage

```ts
import { revenueCatAttributes } from "@betterrewards/revenuecat";

// In your mobile app after capturing clickId via @betterrewards/expo:
await Purchases.setAttributes(revenueCatAttributes(clickId));
```
