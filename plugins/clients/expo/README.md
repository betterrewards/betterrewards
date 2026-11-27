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

```ts
import { createBetterRewardsClient } from "@betterrewards/expo";

const br = createBetterRewardsClient({
  instanceUrl: "https://rewards.your-app.com",
});

// Capture an incoming Universal Link / App Link or manual referral code:
await br.captureUrl("https://your-app.com/?via=ada");
await br.applyCode("ADA");

// Read stored click id or partner/discount info for your paywall:
const clickId = await br.getClickId();
const referral = await br.getReferral();
```
