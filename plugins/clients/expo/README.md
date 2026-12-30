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
import { BetterRewardsProvider } from "@betterrewards/expo";

export default function RootLayout() {
  const { user } = useSession(); // your own login
  return (
    <BetterRewardsProvider
      linking={Linking}
      userId={user?.id}
      userCreatedAt={user?.createdAt} // optional: a new account counts as a sign-up
      // revenueCat={Purchases} // with RevenueCat: syncs betterrewards_referral
    >
      <Stack />
    </BetterRewardsProvider>
  );
}
```

`userId` is the id your app gives the store with a purchase: StoreKit `appAccountToken`, Play `obfuscatedAccountId`, or RevenueCat's `appUserID`. From it the SDK does the rest:

- It binds the user to the referral on the phone (a tapped link, the Install Referrer, a code) and to every later one, and counts them for the partner in Analytics.
- After a sign-out the referral stays for the same user to come back to. When a different user signs in, it is dropped, so it never counts for someone else.
- Undefined means "not known yet" while your session loads, and a sign-out once there was a user. Pass ids of signed-in users only, not a guest id that changes at sign-up.

The provider reads `instanceUrl`, `trackingDomain` and `androidInstallReferrer` from the Config Plugin through `expo-constants` (or the embedded native manifest when `expo-constants` is not installed), so they only need to be configured once. Explicit props (`instanceUrl`, `captureInstallReferrer`) override the Config Plugin values.

On startup, the provider:
- Captures Universal Links / App Links via `linking` (both cold-start initial URL and live URL events), including partner short links on `trackingDomain`.
- Reads the Android Google Play Install Referrer **once per install** (automatically skipped on subsequent launches once consumed, and a safe no-op on iOS).
- Stores the active `clickId` in `expo-secure-store` automatically when installed (or pass a custom `storage` adapter such as AsyncStorage).
- Syncs `betterrewards_referral` to RevenueCat whenever it changes (when `revenueCat` is provided). Call `Purchases.configure()` before the provider mounts (at module scope or in the root layout before rendering it); if RevenueCat is not configured yet, the provider retries for about two minutes and then on the next `refresh()` or app start.

### 3. Take the partner's code on the paywall

`usePartnerCode` is everything behind a code field but its looks. Draw it with your own components:

```tsx
import { usePartnerCode } from "@betterrewards/expo";

export function PartnerCodeField() {
  const { code, setCode, apply, applying, error, partner } = usePartnerCode();
  if (partner) return <Text>Referred by {partner}</Text>;
  return (
    <View>
      <TextInput
        value={code}
        onChangeText={setCode}
        onSubmitEditing={() => apply()}
        placeholder="Partner code"
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Button title="Apply" onPress={() => apply()} disabled={applying} />
      {error === "unknown_code" && <Text>We don't know this code.</Text>}
      {error === "try_again" && <Text>That didn't work. Please try again.</Text>}
    </View>
  );
}
```

- The field takes a code or the partner's link. Don't limit its length to that of a code.
- On an iPhone the hook also picks up the link the user copied on the way to the App Store (see [Partner links on phones](#partner-links-on-phones-optional)). If that fails, the link's code is in `code` with an `error`, so show the field then.
- The code must be applied before buying. A purchase made earlier is never credited.

### 4. Buy, and report the purchase

Buy as usual, with your user id as `appAccountToken` (iOS) or `obfuscatedAccountId` (Android). Then hand the purchase to `reportPurchases`, as [`expo-iap`](https://www.openiap.dev) or `react-native-iap` returns it:

```tsx
const { reportPurchases } = useBetterRewards();

useIAP({
  onPurchaseSuccess: async (purchase) => {
    await reportPurchases([purchase]);
    await finishTransaction({ purchase });
  },
});

// On start: what an earlier run was closed on, or could not have verified.
useEffect(() => {
  if (connected) void getAvailablePurchases().then((purchases) => reportPurchases(purchases));
}, [connected, reportPurchases]);
```

- **Required on Android with Google Play Billing**, unless your instance gets Real-time developer notifications: Google offers no way to list purchases, so one that is neither notified nor reported is never seen. On iOS it makes earnings appear sooner; the App Store's own records bring in the rest. With RevenueCat, skip this step: its webhook reports purchases.
- Each purchase is sent after the user is bound, and until the instance accepts it once. A report without an answer (offline) is also kept on the phone for up to 30 days and sent again on the next start. Purchases older than 30 days and unpaid ones are left out.
- Pass only products that earn commissions. On Android, report consumables and other one-time products with `{ purchaseKind: "one_time" }`.
- With another store library, call `reportConversion({ transactionId })` (iOS) or `reportConversion({ purchaseToken, productId })` (Android).

### 5. Sell the partner price (optional)

When the program gives referred customers a discount in the store, `offerFor` says what to sell in place of each product:

```tsx
const { offerFor, ready } = useBetterRewards();

const offer = offerFor({ productId: "pro_monthly" }); // Android: also basePlanId
// null: the regular product. Otherwise buy offer.productId, and on Android
// offer.basePlanId with the offerToken of offer.offerId, when it is set.
```

- Load the regular product and `offer.productId` together, and show the regular price struck through next to the partner price. Wait for `ready`, or the paywall shows the regular price first. If the store does not return the partner product, sell the regular one.
- It follows the program: a product at the same price with an introductory offer, a product that already costs less, or a Google Play offer. You pick which under **Programs → Products** on the instance.
- `await getPurchaseAttribution({ productId, basePlanId })` answers the same with a fresh request (`productId`, `basePlanId`, `offerId`), for code outside a component.

### How purchases are attributed

- Every purchase that carries the user's id is attributed, from whichever channel reaches your instance first: App Store Server Notifications (and the 12-hourly notification history sync), Google Play RTDN, the RevenueCat webhook, or a report from the app.
- **Configure store notifications** on your instance: App Store Server Notifications V2 for iOS. For Android, Real-time developer notifications (Pub/Sub) are needed only when your app does not report every purchase; otherwise they are a safety net.
- **Give the provider and the store exactly the same id.** On iOS `appAccountToken` must be a UUID; on Android `obfuscatedAccountId` is any id up to 64 characters. Ids are compared ignoring case, and across platforms: use the same id for a user on iOS and Android, and a code entered on one phone credits a purchase on the other. With RevenueCat, pass RevenueCat's `appUserID`.
- **Use ids nobody can guess** (random UUIDs, not sequential numbers): anyone who knows an id can change its binding, which decides who is credited for that user's next purchase.
- **A binding only moves forward.** An account moves to a newer click and never back to an older one; under first-click attribution it keeps its first click for the window unless the user enters a code.
- **The code must be entered before buying.** A binding made after a purchase never claims that purchase or its renewals.
- **Active subscriptions stay with their partner.** A code entered while subscribed changes nothing.
- **Lapsed subscribers can come back through a new partner.** When a subscription has ended and the user enters another partner's code before subscribing again, the new subscription and its renewals are credited to the new partner. The earlier partner keeps what they already earned.

### Without the provider, or doing it yourself

`createBetterRewardsClient` has the same calls for code outside React: `startAutoCapture`, `setUser(userId, { createdAt })` (what the provider's `userId` does), `applyCode`, `applyCopiedLink`, `reportPurchases`, `getPurchaseAttribution`. In components, `useBetterRewards()` also has `applyCode(code)`, which returns why a code failed (`unknown_code`, `invalid_code`, `rate_limited`, `network_error`, `server_error`), and `identify` / `clearAttribution` for apps that keep track of the user themselves.

### Upgrading from 0.4

Nothing breaks. To use less code: pass `userId` to the provider and remove your `identify` and `clearAttribution` calls, replace your code field's state with `usePartnerCode`, and report with `reportPurchases` instead of `reportConversion`.

### Apps without user accounts (no-login mode)

If your app has no login flow, leave out `userId`:

- **RevenueCat**: Pass `revenueCat={Purchases}` to `<BetterRewardsProvider>`. The provider automatically syncs `betterrewards_referral` to RevenueCat's anonymous `$RCAnonymousID` subscriber (with backoff retry), so your purchase code does not change.
- **Direct StoreKit 2 / Google Play Billing**: Read the store identifier directly from `useBetterRewards().client` right before buying:

```tsx
const { client } = useBetterRewards();

// iOS (StoreKit 2): converts clk_<32 hex> to a valid UUID locally (zero network calls)
const appAccountToken = await client.getAppleAppAccountToken();

// Android (Google Play Billing): returns the 36-char clickId
const obfuscatedAccountId = await client.getGooglePlayObfuscatedAccountId();
```

Clicks, conversions, revenue, renewals, and refunds all work in no-login mode (renewals follow `originalTransactionId` / `purchaseToken`). Only Analytics **Users / Sign-ups** counts require a user id.

### Partner links on phones (optional)

Partner short links on the instance's short-link domain (`https://go.your-app.com/alice`) work on phones once the app is set up under **Integrations → Tracking & links → Mobile app links** on the instance (Team ID, bundle ID, App Store ID, package name, signing certificate fingerprints). The instance then serves the Universal Links and App Links files on that domain and sends phone visitors on:

| Visitor | What happens | How the click reaches the app |
|---|---|---|
| iPhone or Android, app installed | The link opens the app directly | `captureUrl` sees `https://go.your-app.com/alice` and records the click (`trackingDomain`) |
| Android, no app | A page with the app as the App Store lists it, the program's discount and the partner's code, and "Get it on Google Play", which continues to Play with the click in `&referrer=` | The provider reads the Play Install Referrer on first launch |
| iPhone, no app | The same page with "Download on the App Store", which copies the partner's link first | `usePartnerCode` on the paywall picks it up, or the user enters the code |
| Inside another app's browser | The same page; "Already installed? Open …" when you set an app URL scheme | The link carries the click id |
| Computer | The website, as before | The web snippet |

A short link's click request carries the remembered user id, so the instance records the click and binds the user in one step; a click id from a link or the Install Referrer is bound right after it is stored. A binding that fails (offline, server error) is kept pending and retried by the provider's `refresh()`, the next app start, or `retryPendingIdentify()`, so store notifications still credit the partner without a code. Codes stay as the fallback, and an entered code always replaces a link.

The App Store passes nothing to a new install, so on an iPhone `usePartnerCode` (or `applyCopiedLink()`, if you build your own field) picks up the copied link when the paywall opens:

- It looks once per install, and only while no referral is stored. Asking iOS whether a web address was copied shows nothing. Only if there is one does the app read it, and iOS then asks the user to allow the paste (iOS 16 and later).
- Only `https://<trackingDomain>/<code>` is used. Any other address is dropped on the phone and never sent.
- If the user does not allow it, nothing happens and the code field is the fallback.
- iOS simulators may not show the prompt and refuse the paste; test it on an iPhone.

A paste button next to the field avoids the permission prompt there (iOS 16 and later; check `isPasteButtonAvailable` from `expo-clipboard` and show your own button otherwise):

```tsx
import { ClipboardPasteButton } from "expo-clipboard";

<ClipboardPasteButton
  acceptedContentTypes={["plain-text"]}
  onPress={(data) => data.type === "text" && void apply(data.text)}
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
