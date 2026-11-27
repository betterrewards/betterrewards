# Plugins

Official plugins for connecting client apps and billing providers to a self-hosted
[betterrewards](../README.md) instance.

Plugins are split into two layers:

- **`plugins/clients/`** — Frontend / client SDKs that capture referral links, install referrers, and referral codes on user devices.
- **`plugins/billing/`** — Backend billing & payment attribution plugins that attach click IDs to purchases and normalize store/processor webhooks into commissions and reversals.

## Client Plugins (`plugins/clients/`)

| Plugin | Package | Platform | Status |
|---|---|---|---|
| [Web](clients/web/README.md) | `@betterrewards/web` | Browser (`br.js`, served at `/v1/br.js`) | Production |
| [Expo](clients/expo/README.md) | `@betterrewards/expo` | Expo (iOS + Android native module & Config Plugin) | Core client & native bridge |

## Billing Plugins (`plugins/billing/`)

| Plugin | Package | Provider | Status |
|---|---|---|---|
| [Stripe](billing/stripe/README.md) | `@betterrewards/stripe` | Stripe Checkout, Customers, Subscriptions, PaymentIntents | Production |
| [Apple IAP](billing/apple-iap/README.md) | `@betterrewards/apple-iap` | StoreKit 2 `appAccountToken` & App Store Server Notifications V2 | Contract & helpers |
| [Google Play](billing/google-play/README.md) | `@betterrewards/google-play` | Play Billing `obfuscatedAccountId` & RTDN / Play Developer API | Contract & helpers |
| [RevenueCat](billing/revenuecat/README.md) | `@betterrewards/revenuecat` | RevenueCat Subscriber Attributes & Webhooks | Contract & helpers |

## Conventions

- Every plugin is an independent workspace package (`@betterrewards/<name>`).
- Shared low-level attribution constants live in `packages/sdk` (`@betterrewards/sdk`), which also re-exports `@betterrewards/stripe` for backwards compatibility.
- Keep heavy platform SDKs (`expo`, `react-native`, native SDKs) out of workspace dependencies so the server monorepo, Docker image, and serverless builds stay lean.
