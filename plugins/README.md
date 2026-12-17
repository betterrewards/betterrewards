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
| [Stripe](billing/stripe/README.md) | `@betterrewards/stripe` | Reference for the Stripe side of web attribution (integrations copy the inline code, no package) | Reference |
| [Paddle](billing/paddle/README.md) | `@betterrewards/paddle` | Paddle Billing webhooks, `custom_data` referral field | Scaffolded (Phase 1) |
| [Polar](billing/polar/README.md) | `@betterrewards/polar` | Polar webhooks (Standard Webhooks), checkout metadata referral field | Scaffolded (Phase 1) |
| [Creem](billing/creem/README.md) | `@betterrewards/creem` | Creem webhooks, metadata referral field | Scaffolded (Phase 1) |
| [Dodo Payments](billing/dodo/README.md) | `@betterrewards/dodo` | Dodo Payments webhooks (Standard Webhooks), metadata referral field | Scaffolded (Phase 1) |
| [Standard Webhooks](billing/standard-webhooks/README.md) | `@betterrewards/standard-webhooks` | Shared Standard Webhooks signature verifier for Polar and Dodo Payments | Foundation |
| [App Store](billing/app-store/README.md) | `@betterrewards/app-store` | StoreKit 2 `appAccountToken`, App Store Server API (Get Transaction Info, 12-hourly Get Notification History) | Production |
| [Google Play](billing/google-play/README.md) | `@betterrewards/google-play` | Play Billing `obfuscatedAccountId`, Play Developer API v3, 12-hourly reconciliation, optional RTDN Pub/Sub | Production |
| [RevenueCat](billing/revenuecat/README.md) | `@betterrewards/revenuecat` | One webhook for App Store, Google Play, Test Store and Web Billing; `betterrewards_referral` subscriber attribute | Production |

## Conventions

- Every plugin is an independent workspace package (`@betterrewards/<name>`). They are not
  published to npm yet; they are used from this repository.
- Shared low-level attribution constants live in `packages/sdk` (`@betterrewards/sdk`), which also re-exports `@betterrewards/stripe` for backwards compatibility.
- Keep heavy platform SDKs (`expo`, `react-native`, native SDKs) out of workspace dependencies so the server monorepo, Docker image, and serverless builds stay lean.
