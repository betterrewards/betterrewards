# `@betterrewards/expo`

Expo Module and Config Plugin for referral attribution on native **iOS (StoreKit 2)**, **Android (Google Play Billing)**, and **RevenueCat** apps backed by a self-hosted [BetterRewards](https://github.com/betterrewards/betterrewards) instance.

## Installation

```sh
npx expo install @betterrewards/expo expo-secure-store
```

After adding the Config Plugin below, run `npx expo prebuild` (or build an Expo development build) so the iOS Associated Domains, Android App Links, and Android Play Install Referrer native module are linked.

> Expo Go does not load custom native modules. `@betterrewards/expo` degrades gracefully in Expo Go, Web, and tests (skipping the Android Play Install Referrer bridge and falling back to in-memory storage when `expo-secure-store` is absent).

## Setup

### 1. Configure `app.config.ts`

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

### 2. Wrap your app in `<BetterRewardsProvider>`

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

The provider reads `instanceUrl` and `androidInstallReferrer` from the Config Plugin through `expo-constants` (or the embedded native manifest when `expo-constants` is not installed), so they only need to be configured once. Explicit props (`instanceUrl`, `captureInstallReferrer`) override the Config Plugin values.

On startup, the provider:
- Captures Universal Links / App Links via `linking` (both cold-start initial URL and live URL events).
- Reads the Android Google Play Install Referrer **once per install** (automatically skipped on subsequent launches once consumed, and a safe no-op on iOS).
- Stores the active `clickId` in `expo-secure-store` automatically when installed (or pass a custom `storage` adapter such as AsyncStorage).
- Syncs `betterrewards_referral` to RevenueCat whenever it changes (when `revenueCat` is provided).

With **RevenueCat**, purchases are attributed through the RevenueCat webhook. Also bind RevenueCat's `appUserID` (step 3) so attribution does not depend on attributes surviving `Purchases.logIn` into an existing user.

### 3. Referral codes on the paywall

The simplest setup that works on both stores: the user enters the partner's code on the paywall, before buying, and the SDK binds **your own user id** to it. Your app keeps StoreKit `appAccountToken` and Play `obfuscatedAccountId` for itself; the SDK never writes to them.

```tsx
// components/Paywall.tsx
import { useBetterRewards } from "@betterrewards/expo";

export function Paywall({ userId }: { userId: string }) {
  const { referral, applyCode, getPurchaseAttribution, reportConversion } = useBetterRewards();

  async function onApplyCode(code: string) {
    const result = await applyCode(code, { externalAccountId: userId });
    if (!result.ok) {
      // "unknown_code" | "invalid_code" | "rate_limited" | "network_error" | "server_error"
      return showError(result.reason);
    }
    // result.referral?.partner.name, result.referral?.discount
  }

  async function onBuy() {
    const { offerId } = (await getPurchaseAttribution()) ?? {};
    // Buy as usual, with YOUR user id as appAccountToken (iOS) / obfuscatedAccountId (Android),
    // and offerId as the referral offer when the program has one. Then, optionally:
    // await reportConversion({ transactionId }) or reportConversion({ purchaseToken })
  }
}
```

How it attributes:

- `applyCode(code, { externalAccountId })` calls `POST /api/track/attribution`, which records the code and binds `(platform, userId)` to it in one request. The SDK remembers the user id and binds it to any later code or link too. If the user signs in after entering a code, call `bindAccount(userId)`; call `clearAttribution()` on sign-out.
- Every purchase that carries that user id is then attributed, from whichever channel reaches your instance first: App Store Server Notifications (and the 12-hourly notification history sync), Google Play RTDN, the RevenueCat webhook, or `reportConversion`. A report that never arrives costs nothing as long as the store notifications are configured.
- `reportConversion` only makes earnings appear sooner. It sends the remembered user id with the stored attribution, and returns the instance's error code (e.g. `transaction_not_found`) or `network_error` when it fails.

Requirements and rules:

- **Configure store notifications** on your instance: App Store Server Notifications V2 for iOS and Real-time developer notifications (Pub/Sub) for Android. Google Play offers no way to list purchases, so on Android a purchase that is neither notified nor reported is never seen.
- **Pass exactly the same id** to `applyCode` / `bindAccount` and to the store. On iOS `appAccountToken` must be a UUID (compared case-insensitively); on Android `obfuscatedAccountId` is compared as is. With RevenueCat, pass RevenueCat's `appUserID`.
- **Use ids nobody can guess** (random UUIDs, not sequential numbers): anyone who knows an id can change its binding, which decides who is credited for that user's next purchase.
- **The code must be entered before buying.** A binding made after a purchase never claims that purchase or its renewals.
- **Active subscriptions stay with their partner.** A code entered while subscribed changes nothing.
- **Lapsed subscribers can come back through a new partner.** When a subscription has ended and the user enters another partner's code before subscribing again, the new subscription and its renewals are credited to the new partner. The earlier partner keeps what they already earned.

`getAppleAppAccountToken()` and `getGooglePlayObfuscatedAccountId()` remain for apps that do not use those fields themselves and want to carry the attribution in the purchase instead.

### Links and install referrers (optional)

`linking` on the provider captures Universal Links and App Links (`?via=<code>` or `?betterrewards_referral=<id>`), and Android reads the Play Install Referrer when the Play Store link carries `&referrer=via%3D<code>`. iOS has no way to pass a link through an App Store install, so links only help users who already have the app. To use codes only, omit `linking` and `domains` and set `androidInstallReferrer: false`.

## Documentation

Full guides for Apple App Store, Google Play, RevenueCat, and Expo live at [betterrewards.network](https://betterrewards.network).

## License

MIT
