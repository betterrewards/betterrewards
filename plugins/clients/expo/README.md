# `@betterrewards/expo`

Expo Module and Config Plugin for referral attribution on native **iOS (StoreKit 2)**, **Android (Google Play Billing)**, and **RevenueCat** apps backed by a self-hosted [BetterRewards](https://github.com/betterrewards/betterrewards) instance.

## Installation

```sh
npx expo install @betterrewards/expo expo-secure-store
```

After adding the Config Plugin below, run `npx expo prebuild` (or build an Expo development build) so the iOS Associated Domains, Android App Links, and Android Play Install Referrer native module are linked.

> Expo Go does not load custom native modules. `@betterrewards/expo` degrades gracefully in Expo Go, Web, and tests (skipping the Android Play Install Referrer bridge and falling back to in-memory storage when `expo-secure-store` is absent, with a console warning in a native build). Without the native module the platform comes from React Native's `Platform.OS`.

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
        // The instance's short-link domain: partner links open the app.
        trackingDomain: "go.your-app.com",
        // Optional: more Universal Links (iOS) / App Links (Android, autoVerify) domains.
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

The provider reads `instanceUrl`, `trackingDomain` and `androidInstallReferrer` from the Config Plugin through `expo-constants` (or the embedded native manifest when `expo-constants` is not installed), so they only need to be configured once. Explicit props (`instanceUrl`, `captureInstallReferrer`) override the Config Plugin values.

On startup, the provider:
- Captures Universal Links / App Links via `linking` (both cold-start initial URL and live URL events), including partner short links on `trackingDomain`.
- Reads the Android Google Play Install Referrer **once per install** (automatically skipped on subsequent launches once consumed, and a safe no-op on iOS).
- Stores the active `clickId` in `expo-secure-store` automatically when installed (or pass a custom `storage` adapter such as AsyncStorage).
- Syncs `betterrewards_referral` to RevenueCat whenever it changes (when `revenueCat` is provided). Call `Purchases.configure()` before the provider mounts (at module scope or in the root layout before rendering it); if RevenueCat is not configured yet, the provider retries for about two minutes and then on the next `refresh()` or app start.

With **RevenueCat**, purchases are attributed through the RevenueCat webhook. Also identify the user with RevenueCat's `appUserID` (step 3) so attribution does not depend on attributes surviving `Purchases.logIn` into an existing user.

### 3. Identify your user and take partner codes

Tell the SDK who the user is with **your own user id**, the one your app passes to the store, and buy with that same id. Your app keeps StoreKit `appAccountToken` and Play `obfuscatedAccountId` for itself; the SDK never writes to them.

```tsx
// After sign-in, and on launch with a restored session:
const { identify } = useBetterRewards();
await identify(userId);
// Right after the user signed up, so the partner also sees a sign-up:
await identify(userId, { signup: true });
```

`identify` binds the referral already on the phone (a tapped link, the Install Referrer, a code) and every later one to the user, and counts the user for the partner in the instance's Analytics: users, and of those, sign-ups. A sign-up counts only when a referral is stored by then.

Give users without a link a place to type a code on the paywall, before buying:

```tsx
// components/Paywall.tsx
import { useBetterRewards } from "@betterrewards/expo";

export function Paywall({ userId }: { userId: string }) {
  const { referral, applyCode, getPurchaseAttribution, reportConversion } = useBetterRewards();

  async function onApplyCode(code: string) {
    const result = await applyCode(code, { userId });
    if (!result.ok) {
      // "unknown_code" | "invalid_code" | "rate_limited" | "network_error" | "server_error"
      return showError(result.reason);
    }
    // result.referral?.partner.name, result.referral?.discount
  }

  async function onBuy(productId: string, basePlanId?: string) {
    // The product the paywall sells: the referral offer is per product.
    const { offerId } = (await getPurchaseAttribution({ productId, basePlanId })) ?? {};
    // Buy as usual, with YOUR user id as appAccountToken (iOS) / obfuscatedAccountId (Android).
    // When offerId is set, it is the App Store referral product to sell instead (iOS), or the
    // Google Play offer whose offerToken goes into BillingFlowParams (Android). Then, once
    // it is paid, report it (required on Android without Pub/Sub, optional elsewhere):
    // await reportConversion({ transactionId }) or reportConversion({ purchaseToken, productId })
  }
}
```

How it attributes:

- `applyCode(code, { userId })` calls `POST /api/track/attribution`, which records the code and binds `(platform, userId)` to it in one request. The SDK remembers the user id and binds it to any later code or link too. If the user signs in after entering a code, `identify(userId)` binds it; call `clearAttribution()` on sign-out.
- Every purchase that carries that user id is then attributed, from whichever channel reaches your instance first: App Store Server Notifications (and the 12-hourly notification history sync), Google Play RTDN, the RevenueCat webhook, or `reportConversion`.
- `reportConversion` sends the remembered user id with the stored attribution, and returns the instance's error code (e.g. `transaction_not_found`) or `network_error` when it fails. On iOS and with RevenueCat it only makes earnings appear sooner. **On Android with Google Play Billing, call it for every purchase** (or set up Pub/Sub, below): Google offers no way to list purchases, so one that is neither notified nor reported is never seen.
- A report the instance does not answer (offline, server error) is kept on the phone for up to 30 days and sent again on the next app start by the provider or `startAutoCapture`, by the provider's `refresh()`, or by `retryPendingReports()`. Reporting the same purchase twice is safe. The app can also be closed before it reports: on start, report again what `queryPurchasesAsync` (`getAvailablePurchases` in expo-iap) returns and you have not acknowledged yet.

Requirements and rules:

- **Configure store notifications** on your instance: App Store Server Notifications V2 for iOS. For Android, Real-time developer notifications (Pub/Sub) are needed only when your app does not report every purchase; otherwise they are a safety net.
- **Pass exactly the same id** to `identify` / `applyCode` and to the store. On iOS `appAccountToken` must be a UUID; on Android `obfuscatedAccountId` is any id up to 64 characters. Ids are compared ignoring case, and across platforms: use the same id for a user on iOS and Android, and a code entered on one phone credits a purchase on the other. With RevenueCat, pass RevenueCat's `appUserID`.
- **Use ids nobody can guess** (random UUIDs, not sequential numbers): anyone who knows an id can change its binding, which decides who is credited for that user's next purchase.
- **A binding only moves forward.** An account moves to a newer click and never back to an older one; under first-click attribution it keeps its first click for the window unless the user enters a code. When the instance keeps the earlier click, `identify` returns `{ ok: true, bound: false }`.
- **The code must be entered before buying.** A binding made after a purchase never claims that purchase or its renewals.
- **Active subscriptions stay with their partner.** A code entered while subscribed changes nothing.
- **Lapsed subscribers can come back through a new partner.** When a subscription has ended and the user enters another partner's code before subscribing again, the new subscription and its renewals are credited to the new partner. The earlier partner keeps what they already earned.

### Apps without user accounts (no-login mode)

If your app has no login flow, skip `identify()` and call `applyCode(code)` without a `userId`:

- **RevenueCat**: Pass `revenueCat={Purchases}` to `<BetterRewardsProvider>`. The provider automatically syncs `betterrewards_referral` to RevenueCat's anonymous `$RCAnonymousID` subscriber (with backoff retry), so your purchase code does not change.
- **Direct StoreKit 2 / Google Play Billing**: Read the store identifier directly from `useBetterRewards().client` right before buying:

```tsx
const { client } = useBetterRewards();

// iOS (StoreKit 2): converts clk_<32 hex> to a valid UUID locally (zero network calls)
const appAccountToken = await client.getAppleAppAccountToken();

// Android (Google Play Billing): returns the 36-char clickId
const obfuscatedAccountId = await client.getGooglePlayObfuscatedAccountId();
```

Clicks, conversions, revenue, renewals, and refunds all work in no-login mode (renewals follow `originalTransactionId` / `purchaseToken`). Only Analytics **Users / Sign-ups** counts require `identify()`.

### Partner links on phones (optional)

Partner short links on the instance's short-link domain (`https://go.your-app.com/alice`) work on phones once the app is set up under **Integrations → Tracking & links → Mobile app links** on the instance (Team ID, bundle ID, App Store ID, package name, signing certificate fingerprints). The instance then serves the Universal Links and App Links files on that domain and sends phone visitors on:

| Visitor | What happens | How the click reaches the app |
|---|---|---|
| iPhone or Android, app installed | The link opens the app directly | `captureUrl` sees `https://go.your-app.com/alice` and records the click (`trackingDomain`) |
| Android, no app | A page with the app as the App Store lists it, the program's discount and the partner's code, and "Get it on Google Play", which continues to Play with the click in `&referrer=` | The provider reads the Play Install Referrer on first launch |
| iPhone, no app | The same page with "Download on the App Store", which copies the partner's link first | `applyCopiedLink` on the paywall, or the user enters the code (`applyCode`) |
| Inside another app's browser | The same page; "Already installed? Open …" when you set an app URL scheme | The link carries the click id |
| Computer | The website, as before | The web snippet |

A short link's click request carries the remembered user id, so the instance records the click and binds the user in one step; a click id from a link or the Install Referrer is bound right after it is stored. A binding that fails (offline, server error) is kept pending and retried by the provider's `refresh()`, the next app start, or `retryPendingIdentify()`, so store notifications still credit the partner without a code. Codes stay as the fallback, and an entered code always replaces a link.

The App Store passes nothing to a new install, so for the iPhone case let the app pick up the copied link when the paywall opens, as soon as you know the user id:

```tsx
const { applyCopiedLink } = useBetterRewards();

useEffect(() => {
  void applyCopiedLink({ userId }).then((result) => {
    // null: nothing to apply. Otherwise the link's code, applied (`ok`) or not (offline).
    if (result && !result.ok) setCode(result.code);
  });
}, [applyCopiedLink, userId]);
```

- It looks once per install, and only while no referral is stored. Asking iOS whether a web address was copied shows nothing. Only if there is one does the app read it, and iOS then asks the user to allow the paste (iOS 16 and later).
- Only `https://<trackingDomain>/<code>` is used. Any other address is dropped on the phone and never sent.
- If the user does not allow it, the result is null and the code field is the fallback.
- iOS simulators may not show the prompt and refuse the paste; test it on an iPhone.

Keep a code field on the paywall. `applyCode` takes the code or the partner's link, so do not limit the field's length to a code's 64 characters. A paste button avoids the permission prompt there (iOS 16 and later; check `isPasteButtonAvailable` from `expo-clipboard` and show a text field otherwise):

```tsx
import { ClipboardPasteButton } from "expo-clipboard";

<ClipboardPasteButton
  acceptedContentTypes={["plain-text"]}
  onPress={(data) => data.type === "text" && onApplyCode(data.text)}
  style={{ width: 160, height: 44 }}
/>;
```

With Expo Router, keep these links from opening a missing screen:

```ts
// app/+native-intent.tsx
import { isReferralLink } from "@betterrewards/expo";

export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  // The provider captures the referral; open the app where it normally starts.
  // Pass the provider's `params` as the third argument if you use custom ones.
  return isReferralLink(path, ["go.your-app.com"]) ? "/" : path;
}
```

`linking` also captures `?via=<code>` and `?betterrewards_referral=<id>` on any of your `domains`. To use codes only, omit `linking`, `trackingDomain` and `domains`, and set `androidInstallReferrer: false`.

## Documentation

Full guides for Apple App Store, Google Play, RevenueCat, and Expo live at [betterrewards.network](https://betterrewards.network).

## License

MIT
