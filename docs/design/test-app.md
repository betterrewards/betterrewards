# BetterRewards test app: architecture and technical design

Status: design record. Automated sandbox E2E harnesses and recorded replay fixtures for Stripe,
Apple App Store (TestFlight), Google Play and RevenueCat are now implemented under `scripts/e2e-*`,
`.github/workflows/e2e-*.yml` and `apps/app/test/recorded/`. The sections below preserve the
original technical design.

## 1. Purpose

One app that exercises every way a merchant connects BetterRewards to a payment provider, with
real sandbox purchases and real provider notifications, from attribution to the end of a
subscription:

| Path | How a real merchant uses it | What the app adds over today's CI |
|---|---|---|
| iOS direct (StoreKit 2) | `@betterrewards/expo` + StoreKit, `reportConversion`, Notification History sync | Everything: today only credentials and an empty history are checked |
| Android direct (Play Billing) | `@betterrewards/expo` + Play Billing, `reportConversion`, RTDN, reconciliation | Everything: today only credentials and voided purchases are checked |
| RevenueCat | `react-native-purchases` + `betterrewards_referral` attribute, RevenueCat webhook | Real App Store and Play purchases through RevenueCat (Test Store is already automated) |
| Stripe | `br.js` snippet on the website, Stripe Checkout / Payment Links | Hosted Checkout, which automation cannot pass (hCaptcha) |

### Goals

- Real money paths in sandbox: purchases are made by Apple, Google, RevenueCat and Stripe test
  environments, and the instance receives their real signed data.
- Both attribution forms per platform: a `?via=` link and a code typed in the app.
- The whole lifecycle per platform: first payment, renewal, cancellation and expiry, refund (and
  dispute where the platform has one), with the commission ledger checked at every step.
- A person only does what a store requires a person for (buying, and on iOS cancelling and
  requesting a refund). Everything else is driven and checked by CI.
- The app doubles as the reference integration for merchants using StoreKit 2 / Play Billing
  directly.

### Non-goals

- Publishing the app to either store. It is a development build, installed by developers and
  license testers only.
- Native Stripe payments in the app (PaymentSheet). Merchants sell digital goods through Stripe on
  the web; the app opens the merchant's web store instead.
- Unattended device automation (UI scripts on a device farm). Possible later (section 11), not
  part of this design.
- Load or performance testing.

## 2. Architecture

```text
                       GitHub Actions: "Assisted end-to-end" (workflow_dispatch)
┌──────────────────────────────────────────────────────────────────────────────────────┐
│  runner                                                                              │
│  ┌──────────────────────┐   ┌───────────────────┐   ┌──────────────────────────────┐ │
│  │ BetterRewards stack  │   │ Demo store (static│   │ Lifecycle driver (run.mjs)   │ │
│  │ app + worker +       │   │ page: br.js +     │   │ - prepares program, partner, │ │
│  │ postgres + mailpit   │   │ Payment Link)     │   │   clicks, codes, run config  │ │
│  │ (sandbox modes)      │   └─────────┬─────────┘   │ - waits for purchases        │ │
│  └───────▲───────▲──────┘             │             │ - drives cancel/refund APIs  │ │
│          │       │ forward            │             │ - asserts ledger + referrals │ │
│          │       │ (filtered)         │             │ - writes the job summary     │ │
│          │  ┌────┴─────────────┐      │             └──────────────────────────────┘ │
│          │  │ RTDN relay       │◄─ Pub/Sub pull subscription (Google Play)           │
│          │  └──────────────────┘                                                     │
│   tunnel A (instance)                tunnel B (store)                                │
└──────────┼───────────────────────────────┼───────────────────────────────────────────┘
           │ https                         │ https
           │                               │
   ┌───────┴───────────────────────────────┴────────┐        ┌──────────────────────────┐
   │ Test app (Expo dev build) on iPhone / Android  │        │ Provider sandboxes        │
   │  Configure (QR / deep link)                    │───────►│ App Store sandbox         │
   │  Attribution (@betterrewards/expo)             │        │ Google Play (license test)│
   │  Direct store (expo-iap)                       │        │ RevenueCat (+ Test Store) │
   │  RevenueCat (react-native-purchases)           │        │ Stripe test mode          │
   │  Stripe (in-app browser → demo store)          │        └──────────┬───────────────┘
   └────────────────────────────────────────────────┘                   │
              ▲                                                         │ notifications:
              └── tester scans the QR from the job log                  │ App Store history (pulled),
                                                                        │ RTDN (Pub/Sub), RevenueCat
                                                                        │ webhook, Stripe webhook
```

Notification routes into the instance:

| Provider | Route | How it reaches a CI instance |
|---|---|---|
| App Store | `syncAppleNotificationHistory` (Get Notification History), plus `POST /api/track/conversion` | Pulled by the instance; no inbound URL needed. `APPLE_IAP_SYNC_CRON="* * * * *"` in CI |
| Google Play | `POST /api/webhooks/google-play?token=…` (RTDN), `POST /api/track/conversion`, reconciliation job | RTDN relay: pull subscription → filter → forward. Reconciliation (`GOOGLE_PLAY_SYNC_CRON`) as backstop |
| RevenueCat | `POST /api/webhooks/revenuecat` | Webhook integration created per run through API v2, pointing at tunnel A (as today) |
| Stripe | `POST /api/stripe/webhook` | Stripe CLI forwarder (as today) |

## 3. The assisted run

A run is started by hand (`workflow_dispatch`) when a tester is available. Inputs:

| Input | Values |
|---|---|
| `path` | `ios`, `android`, `revenuecat-ios`, `revenuecat-android`, `stripe` |
| `scenarios` | `all` (default) or a comma list: `link`, `code`, `renewal`, `cancel`, `refund`, `dispute` |
| `wait_minutes` | how long to wait for the tester at each manual step (default 15) |

Phases:

1. **Prepare** (automatic, ~3 min). Build and start the stack with only the path's provider
   enabled (section 4), open tunnels, create a program (lifetime, 30-day hold so commissions stay
   pending), a partner, a link click and a typed-code attribution, provider-side resources (RTDN
   relay, RevenueCat webhook, Stripe Payment Link) and the **run config**.
2. **Hand-off**. The job log and summary show the run config as a QR code and as a
   `brtest://configure?c=…` link, plus the checklist for the tester.
3. **Purchases** (tester, ~2 min). Scan, then buy scenario A (attributed by link) and scenario B
   (attributed by typed code). The app reports each purchase and shows "reported".
4. **Lifecycle** (mostly automatic). The driver waits for each step and checks the ledger; on
   iOS it prompts the tester for the steps only a device can do.
5. **Report and clean up**. A per-scenario table in the job summary; provider resources removed;
   tunnels and stack stopped.

### Scenarios per path

| Path | Scenario A (link) | Scenario B (typed code) |
|---|---|---|
| Android direct | `pro` monthly: purchase → 1 renewal (5 min) → `subscriptionsv2.cancel` by CI → expiry | `standard` monthly: purchase → `orders.refund?revoke=true` by CI → reversal + end |
| iOS direct | monthly: purchase → 1 renewal (3-min rate) → tester turns off renewal → expiry | monthly (second product): purchase → tester requests a refund in the app → `REFUND` → reversal |
| RevenueCat (Android) | as Android A, through RevenueCat | refund through RevenueCat API v2 (Play transaction refund) |
| RevenueCat (iOS) | as iOS A, through RevenueCat | tester refund request, through RevenueCat |
| Stripe | Payment Link subscription via the store page: checkout → refund before approval by CI | one-time Payment Link with the code: checkout → dispute card `4000 0000 0000 0259` → void |

Expected durations: Android ~20 min, iOS ~25 min, RevenueCat ~25 min, Stripe ~10 min.

## 4. Billing modes and isolation

A run enables exactly one provider family on the instance, through environment variables:

| Path | Instance environment |
|---|---|
| `ios` | `APPLE_IAP_*`, `APPLE_IAP_MODE=sandbox`, `APPLE_IAP_SYNC_CRON="* * * * *"` |
| `android` | `GOOGLE_PLAY_*`, `GOOGLE_PLAY_MODE=sandbox`, `GOOGLE_PLAY_WEBHOOK_TOKEN`, `GOOGLE_PLAY_SYNC_CRON="* * * * *"` |
| `revenuecat-*` | `REVENUECAT_WEBHOOK_SECRET`, `REVENUECAT_MODE=sandbox` (no Apple or Google variables) |
| `stripe` | `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET` |

The same App Store or Play order must never reach the instance through both a direct
integration and RevenueCat, or it would be counted twice. Merchants choose one; so does a run.
The app follows the run config's `mode` and initialises only that billing SDK (section 5.5).

## 5. The app

### 5.1 Technology

| Concern | Choice | Note |
|---|---|---|
| Framework | Expo SDK 58, Expo Router, TypeScript strict | Development build (`expo-dev-client`); Expo Go cannot load the native modules |
| Direct store purchases | `expo-iap` 6.7.x (OpenIAP, MIT) | StoreKit 2 and Play Billing behind one API: `appAccountToken`, `obfuscatedAccountIdAndroid`, `beginRefundRequestIOS`, `showManageSubscriptionsIOS`, `deepLinkToSubscriptions` |
| RevenueCat | `react-native-purchases` | Test Store key or the platform keys of the RevenueCat project |
| Attribution | `@betterrewards/expo` (this repo) | `captureUrl`, `applyCode`, `getAppleAppAccountToken`, `getGooglePlayObfuscatedAccountId`, `reportConversion` |
| QR scanning | `expo-camera` | Also accepts the config from a `brtest://` link or the clipboard |
| Stripe | `expo-web-browser` | Opens the demo store page in the system browser |
| Storage | `expo-secure-store`, namespaced per run | See 5.6 |

Versions are pinned exactly, like the rest of the repository.

### 5.2 Location and build

`testing/app/`, outside the pnpm workspace globs, with its own `package.json` and lockfile:

- The server image (`Dockerfile`) copies workspace package manifests one by one; an Expo app in
  the workspace would enter the root lockfile and every server install.
- React Native tooling prefers a hoisted `node_modules`; its own project can set
  `node-linker=hoisted` without changing the monorepo.
- `@betterrewards/expo` is consumed with `link:../../plugins/clients/expo`, so the app always
  tests the SDK on the same commit.

Builds:

- iOS: `expo prebuild` + Xcode with the owner's team (development signing), or EAS Build
  (development profile). Bundle id from `TEST_APP_IOS_BUNDLE_ID`.
- Android: `expo prebuild` + Gradle debug build, sideloaded on the license tester's device.
  Package from `TEST_APP_ANDROID_PACKAGE`; Play allows license testers to buy from a sideloaded
  build whose package matches the Play Console app.
- CI job `test-app` (path-filtered): install, typecheck, lint, unit tests, and
  `expo prebuild --no-install` for both platforms as a configuration check. No native build in
  CI in phase 1.

**Decision D1**: reuse the existing app's bundle id and package (products `pro` / `standard`
already exist on Play) or create dedicated test apps in App Store Connect and Play Console.

### 5.3 Run config

Carried by the QR code and the `brtest://configure?c=<base64url>` link. It holds no secrets:
only public URLs, public ids and public SDK keys.

```json
{
  "v": 1,
  "runId": "br-e2e-mx4abc",
  "mode": "direct | revenuecat | stripe",
  "platform": "ios | android",
  "instanceUrl": "https://<tunnel-a>",
  "storeUrl": "https://<tunnel-b>/?via=<code>",
  "link": "https://<tunnel-b>/?via=<code>",
  "code": "<partner code>",
  "products": { "linkScenario": "pro_monthly", "codeScenario": "standard_monthly" },
  "revenuecat": { "apiKey": "<public SDK key>", "offering": "default" },
  "expiresAt": "2026-12-01T09:00:00Z"
}
```

The app refuses configs that are expired, have an unknown `v`, or point at non-HTTPS URLs.

### 5.4 Screens

| Screen | Purpose |
|---|---|
| Run | Current run, mode, instance health (`GET /api/health`), next step for the tester |
| Configure | Scan QR, open `brtest://` link, or paste; shows what was applied |
| Attribution | Open the link (`captureUrl`), enter the code (`applyCode`), show the click id, `appAccountToken`, `obfuscatedAccountId` and the partner from `getReferral` |
| Store (direct) | Products from the run config, Buy A / Buy B, report status, Manage subscriptions, Request refund (iOS), Restore |
| RevenueCat | Configure with the run key, set `betterrewards_referral`, list the offering, buy, show customer info |
| Stripe | Open the demo store link (`storeUrl`) in the browser |
| Log | Every SDK and store call with its result; share as text for bug reports |

Each scenario button shows which attribution it uses, so the tester cannot buy B with A's.

### 5.5 Purchase flow (direct mode)

1. Attribution is applied first (link for A, code for B). The app clears the stored click id
   between scenarios (per-run storage, 5.6).
2. Build the request with the SDK:
   - iOS: `appAccountToken = getAppleAppAccountToken()`.
   - Android: `obfuscatedAccountIdAndroid = getGooglePlayObfuscatedAccountId()` and the
     referral offer token when `getReferral().mobileOffers` names one.
3. `requestPurchase` through `expo-iap`; on the purchase update:
   - iOS: `reportConversion({ platform: "ios", transactionId })`.
   - Android: `reportConversion({ platform: "android", purchaseToken, productId })`.
4. Finish (iOS) or acknowledge (Android) only after the instance accepted the report; on failure
   keep the transaction unfinished and offer Retry, so nothing is lost.
5. In RevenueCat mode `expo-iap` is never initialised: RevenueCat completes transactions, and
   two SDKs finishing the same transaction would race. Switching modes requires an app restart,
   enforced by the Run screen.

### 5.6 Storage per run

`@betterrewards/expo` accepts a `storage` adapter. The app passes `expo-secure-store` with keys
prefixed by `runId`, so a click id from one run (or instance) never leaks into the next, and
"Reset attribution" only needs to change the prefix. No SDK change is needed.

### 5.7 Deep links

The app registers the `brtest` scheme. A `?via=` link reaches the app as
`brtest://open?via=<code>`, which `captureUrl` already parses. Universal Links / App Links are
not used for tunnels (their hostnames change every run).

## 6. CI side

### 6.1 Layout

```text
scripts/e2e-assisted/
  ci.sh                # stack, tunnels, provider resources, then run.mjs
  run.mjs              # prepare → hand-off → per-path driver → summary
  paths/ios.mjs        # App Store sync waits and tester prompts
  paths/android.mjs    # Play API: cancel, refund+revoke; RTDN relay
  paths/revenuecat.mjs # webhook integration, RevenueCat refunds
  paths/stripe.mjs     # Payment Links, refunds, disputes
  store/index.html     # demo store: br.js + Payment Link buttons
scripts/e2e-lib/       # shared helpers extracted from e2e-stripe / e2e-revenuecat
.github/workflows/e2e-assisted.yml
```

`scripts/e2e-lib` takes over `db`, `waitFor`, `mailTo`, `signIn`, `field`, `createProgram`,
`addPartner`, `trackClick` and the tunnel logic, which are duplicated today.

### 6.2 Google Play RTDN relay

- Owner creates once: a pull subscription `betterrewards-e2e` on the app's RTDN topic, and
  grants the service account `roles/pubsub.subscriber` on that subscription only.
- At start the driver seeks the subscription to "now", so older messages are skipped.
- The relay pulls, decodes each notification, and forwards it (unchanged envelope, with the
  run's `GOOGLE_PLAY_WEBHOOK_TOKEN`) only if its `purchaseToken` belongs to this run, meaning it
  was reported through `/api/track/conversion`. Everything else is acknowledged and dropped, and
  never written to logs, because the topic may also carry production notifications.
- The reconciliation job runs every minute as a backstop. A scenario passes only if the RTDN path
  delivered (checked in `billing_provider_events`), so the relay cannot hide a broken webhook.

**Decision D2**: use the existing RTDN topic with this subscription, or rely on reconciliation
only until RTDN is set up.

### 6.3 App Store

- The instance pulls Notification History every minute. The App Store Connect app needs a sandbox
  notification URL configured. **Verify V1**: whether the history is populated when that URL is
  any HTTPS endpoint answering 200 (the merchant's existing server stays as it is).
- Tester prompts are printed as `::notice::` lines and in the job summary, with the exact device
  path (Settings → App Store → Sandbox Account → Manage) and the deadline.

### 6.4 Stripe demo store

`store/index.html` is served on tunnel B. It loads `br.js` from tunnel A, so the click is
recorded on the store domain and `br.js` tags the Payment Links with `client_reference_id`,
exactly as on a merchant's site. Payment Links are created per run through the Stripe API and
deactivated at the end.

### 6.5 Assertions

For every scenario, read from the instance database:

- The referral exists for the right partner. Its click has `source = 'code'` for B and not for
  A, and the link funnel (`clicks` excluding codes) counts only A.
- The ledger matches the expected sequence (kind, amount, state, void reason) after each step,
  with amounts derived from the store's price (never from the client).
- `subscription_status` / `subscription_ended_at` follow the lifecycle; a late notification never
  reopens an ended subscription.
- `billing_provider_events` / `stripe_events`: no `failed` rows at the end; each expected event
  type appears exactly once.
- Re-delivering one notification (relay or Stripe CLI resend) changes nothing (idempotency).

### 6.6 Reporting

The job summary has one row per scenario and step with pass/fail, elapsed time and the event that
proved it. On failure it also lists the provider events received and the ledger, as the Stripe
and RevenueCat runs do today.

## 7. Security and privacy

- No secret in the app, the QR code or the logs. Provider secrets stay in GitHub secrets and the
  instance environment. The QR holds public URLs and public SDK keys only.
- Repository logs may be public: the run config is useless after the run (tunnels close, the
  instance is destroyed) and carries no personal data. Test accounts use `example.com` emails.
- Production RTDN messages, if the topic is shared, are dropped unread (6.2).
- Sandbox only: instances run with `*_MODE=sandbox` and ignore production events.
- The service account's Play permissions (cancel, refund) are already granted; the driver only
  acts on purchase tokens and orders created in the run.

## 8. Prerequisites (owner)

| Area | Item |
|---|---|
| Apple | App Store Connect app (D1), two monthly auto-renewable subscriptions in one group, Paid Apps agreement, two sandbox accounts with renewal rate "every 3 minutes", sandbox notification URL (V1), development signing for the bundle id |
| Google | Play Console app (D1) with `pro` / `standard` monthly base plans (exist today), a license tester Google account on an Android phone, Pub/Sub subscription and role (D2) |
| RevenueCat | The same bundle id / package connected to the RevenueCat project, products imported, an offering; existing v2 secret key |
| Stripe | Existing test key; Payment Links are created by the run |
| Devices | One iPhone and one Android phone with Play Store (V2, V3) |
| GitHub secrets | Existing `APPLE_IAP_*`, `GOOGLE_PLAY_*`, `REVENUECAT_*`, `STRIPE_TEST_API_KEY`; new `GOOGLE_PLAY_RTDN_SUBSCRIPTION`, `REVENUECAT_IOS_API_KEY`, `REVENUECAT_ANDROID_API_KEY` |

## 9. Delivery plan

| Phase | Scope | Output |
|---|---|---|
| 0. Verification | V1–V5 on real accounts | Decisions recorded here; blockers known |
| 1. Skeleton + Android | App shell, Configure, Attribution, Direct store (Android), RTDN relay, Android driver, shared `e2e-lib` | Assisted Android run green |
| 2. iOS | Direct store (iOS), refund request, App Store driver and prompts | Assisted iOS run green |
| 3. RevenueCat | RevenueCat screen, both platforms, RevenueCat refunds | Assisted RevenueCat runs green |
| 4. Stripe | Demo store, Payment Links, refund and dispute | Assisted Stripe run green |
| 5. Docs | Merchant integration guide based on the app; tester runbook | README sections and `docs/guides/testing-mobile.md` |

## 10. Acceptance criteria

A phase is accepted when its criteria pass on two consecutive assisted runs.

### General

- **AC-G1** The app builds from a clean checkout for iOS and Android with documented commands;
  `testing/app` typecheck, lint and unit tests pass in CI; the server's lockfile and image are
  unchanged by the app.
- **AC-G2** A tester goes from "workflow started" to "purchases reported" by scanning one QR code
  and pressing the scenario buttons; no URL or id is typed by hand.
- **AC-G3** The app rejects an expired, unknown-version or non-HTTPS run config with a visible
  reason.
- **AC-G4** Attribution from a previous run never appears in a new run.
- **AC-G5** No secret appears in the app bundle, the run config or the job logs (checked by
  gitleaks on the build output and a grep of the logs for each secret's prefix).
- **AC-G6** Every run removes what it created at the provider (RevenueCat webhook integration,
  Payment Links, Pub/Sub seek state) even when it fails.
- **AC-G7** The job summary shows pass/fail per scenario and step; on failure it shows the
  received events and the ledger.

### Attribution (every path)

- **AC-A1** Scenario A is attributed to the partner through the link click; scenario B through
  the typed code, whose click has `source = 'code'` and is excluded from the link funnel.
- **AC-A2** The store-side field carries the attribution: Apple `appAccountToken`, Google
  `obfuscatedExternalAccountId`, RevenueCat `betterrewards_referral`, Stripe
  `client_reference_id`, each verified from the provider's own data.
- **AC-A3** A purchase made without attribution creates no referral and no commission.

### Android direct

- **AC-D1** First purchase: one pending earning per scenario, amount = program rate × Play's
  price for that order.
- **AC-D2** Renewal (≤ 7 min after purchase): a second pending earning for A, delivered by RTDN
  (if D2 = RTDN) and matched to the existing referral without the device.
- **AC-D3** Cancellation by CI: `SUBSCRIPTION_CANCELED` recorded, no further earnings, the
  referral is expired after the period ends.
- **AC-D4** Refund + revoke by CI: B's pending earnings are voided (`void_reason` refund) or
  reversed, and B's referral ends.
- **AC-D5** A replayed RTDN changes nothing.

### iOS direct

- **AC-I1** First purchase: one pending earning per scenario from the Apple-signed transaction.
- **AC-I2** Renewal (`DID_RENEW`, ≤ 6 min at the 3-minute rate) earns again for A.
- **AC-I3** Turning off renewal: `DID_CHANGE_RENEWAL_STATUS` then `EXPIRED`; the referral is
  expired and no later notification reopens it.
- **AC-I4** Refund request approved in sandbox (V4): `REFUND` voids B's pending earning.
- **AC-I5** Every Apple notification is verified against Apple's root certificates; none is
  `failed`.

### RevenueCat (per platform)

- **AC-R1** Purchases through RevenueCat attribute and earn as in AC-D1 / AC-I1, through the
  RevenueCat webhook only (no Apple or Google integration enabled).
- **AC-R2** Renewal earns; expiry ends the referral; a RENEWAL delivered after EXPIRATION earns
  but does not reopen it.
- **AC-R3** Refund (`CANCELLATION` with a refund reason) voids the pending earning.

### Stripe

- **AC-S1** The demo store records the click and `br.js` tags the Payment Link; a completed hosted
  Checkout is attributed by `client_reference_id`.
- **AC-S2** A refund before approval voids the commission; a dispute voids it.
- **AC-S3** Cancelling the subscription records the end on the referral.

### Docs

- **AC-X1** A tester runbook covers device setup, accounts and every manual step with
  screenshots.
- **AC-X2** The merchant guide shows the direct StoreKit 2 and Play Billing integration taken
  from the app's code.

## 11. Verification items (phase 0)

| Id | Question | How to check |
|---|---|---|
| V1 | Does App Store Notification History fill with any HTTPS sandbox URL? | Configure a 200 endpoint, buy once, call Get Notification History |
| V2 | Can the iOS Simulator buy with a sandbox account, or is an iPhone required? | Try on Simulator with a development build |
| V3 | Can an Android emulator with a Play image buy as a license tester? | Try on an emulator; else a phone |
| V4 | Can a sandbox refund request be approved (or is it automatic)? | `beginRefundRequestIOS` on a sandbox purchase, watch history |
| V5 | Do Play API cancel and refund on test purchases emit RTDNs? | Cancel and refund one test purchase, watch the subscription |

## 12. Later

- Unattended runs: an Android emulator (if V3 holds) driven by Maestro in CI; a self-hosted Mac
  runner for iOS. Only after the assisted runs are stable.
- A persistent sandbox instance with fixed URLs, if the per-run tunnels prove unreliable.
