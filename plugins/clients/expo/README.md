# `@betterrewards/expo`

Expo Module and Config Plugin for referral attribution on native **iOS (StoreKit 2)** and **Android (Google Play Billing)** apps backed by a self-hosted [betterrewards](../../../README.md) instance.

## Structure

```text
plugins/clients/expo/
├── app.plugin.js             # Expo Config Plugin entry
├── expo-module.config.json   # Expo Modules autolinking manifest (iOS + Android)
├── plugin/src/index.ts       # Config plugin: Associated Domains, App Links & Play Install Referrer
├── src/
│   ├── index.ts              # Public SDK exports
│   ├── client.ts             # Attribution state machine (Deep Link, Play Referrer, applyCode, referrals)
│   ├── storage.ts            # Persistent storage interface (SecureStore / AsyncStorage / memory)
│   ├── native.ts             # Expo native module bridge with safe fallback
│   └── types.ts              # Shared TypeScript types
├── ios/
│   ├── BetterRewardsExpo.podspec
│   └── BetterRewardsExpoModule.swift
├── android/
│   ├── build.gradle
│   └── src/main/java/network/betterrewards/expo/BetterRewardsExpoModule.kt
└── test/
    ├── client.test.ts        # Vitest unit tests
    └── config.test.ts        # Config Plugin options reaching the provider
```

## Usage

Not published to npm yet; use it from this repository.

```ts
// app.config.ts
export default {
  plugins: [
    [
      "@betterrewards/expo",
      {
        instanceUrl: "https://rewards.your-app.com",
        // Universal Links (iOS) and App Links (Android, autoVerify) for these domains.
        domains: ["your-app.com"],
        androidInstallReferrer: true,
      },
    ],
  ],
};
```

```tsx
// app/_layout.tsx
import { Linking } from "react-native";
import Purchases from "react-native-purchases"; // only with RevenueCat
import { BetterRewardsProvider } from "@betterrewards/expo";

export default function RootLayout() {
  return (
    <BetterRewardsProvider
      linking={Linking}
      revenueCat={Purchases} // syncs betterrewards_referral to RevenueCat whenever it changes
    >
      <Stack />
    </BetterRewardsProvider>
  );
}
```

The provider reads `instanceUrl` and `androidInstallReferrer` from the Config Plugin through
`expo-constants` (or the native manifest when it is not installed), so they are set once; props
of the same name (`instanceUrl`, `captureInstallReferrer`) override them.

The provider captures Universal Links / App Links and the Android Play Install Referrer, and keeps
the click id in `expo-secure-store` when it is installed (or pass `storage`). With RevenueCat,
that is all: purchases are attributed through its webhook.

With StoreKit 2 or Play Billing directly, use the paywall helpers:

```tsx
// components/Paywall.tsx
import { useBetterRewards } from "@betterrewards/expo";

export function Paywall() {
  const { referral, applyCode, getPurchaseAttribution, reportConversion } = useBetterRewards();
  // Referred visitors see the referral SKU (Pay Up Front Introductory Offer) when configured.
  const yearlySku = referral?.mobileOffers?.appleOfferId ?? "pro_yearly";

  async function onBuy() {
    const attr = await getPurchaseAttribution({ productId: yearlySku });
    // iOS: pass attr.appAccountToken to StoreKit 2, then reportConversion({ transactionId })
    // Android: pass attr.obfuscatedAccountId and attr.offerId to Play Billing,
    //          then reportConversion({ purchaseToken })
  }
  // applyCode(code) handles a "Have a code?" field (POST /api/track/attribution).
}
```

Already using your own user id as `appAccountToken` / `obfuscatedAccountId`? Pass
`reportConversion({ ..., externalAccountId })`: the SDK adds the stored click id and the instance
checks it against the store's signed data.
