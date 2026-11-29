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
    └── client.test.ts        # Vitest unit tests
```

## Planned usage

```ts
// app.config.ts
export default {
  plugins: [
    [
      "@betterrewards/expo",
      {
        instanceUrl: "https://rewards.your-app.com",
        associatedDomains: ["applinks:your-app.com"],
        androidInstallReferrer: true,
      },
    ],
  ],
};
```

```tsx
// app/_layout.tsx
import { Linking } from "react-native";
import * as SecureStore from "expo-secure-store";
import { BetterRewardsProvider } from "@betterrewards/expo";

export default function RootLayout() {
  return (
    <BetterRewardsProvider
      instanceUrl="https://rewards.your-app.com"
      linking={Linking}
      storage={SecureStore}
    >
      <Stack />
    </BetterRewardsProvider>
  );
}
```

```tsx
// components/Paywall.tsx
import { useBetterRewards } from "@betterrewards/expo";

export function Paywall() {
  const { referral, applyCode, getPurchaseAttribution, reportConversion } = useBetterRewards();
  const yearlySku = referral ? (referral.mobileOffers?.appleOfferId ?? "pro_yearly_referral") : "pro_yearly";

  async function onBuy() {
    const attr = await getPurchaseAttribution({ productId: yearlySku });
    // iOS: attr?.platform === "ios" -> attr.appAccountToken, attr.offerId -> reportConversion({ transactionId })
    // Android: attr?.platform === "android" -> attr.obfuscatedAccountId, attr.offerId -> reportConversion({ purchaseToken })
  }
}
```
