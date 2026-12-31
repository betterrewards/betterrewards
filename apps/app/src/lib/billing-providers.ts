import { type BillingPlatform, type BillingProvider, billingProviderSchema } from "./provider-ids";
import { DOCS } from "./docs";

/**
 * What the app knows about each billing provider without its server code: name, how purchases
 * are proven, the platforms it covers by default, its setup page and guide. Keyed by the
 * protocol's providers, so a provider added there does not compile until it has an entry here.
 * Client-safe: onboarding and the admin menu read it too. The server side of each provider is
 * its connector (`server/billing/connectors.ts`), which builds on this entry.
 */
export type BillingProviderInfo<P extends BillingProvider = BillingProvider> = {
  id: P;
  /** Product name, shown as is in every language. */
  label: string;
  /** Where space is short (the overview): the platform a store stands for. */
  shortLabel: string;
  /** Which proof the launch checklist asks for: the web snippet, or an app's purchase event. */
  tracking: "web" | "app";
  /** Platforms advertised until the owner picks (`billing_provider_platforms`). */
  defaultPlatforms: readonly BillingPlatform[];
  /** The app store this provider is, for that platform's apps (null: not a store). */
  appStore: "ios" | "android" | null;
  /** The provider's setup page in the admin. */
  adminPath:
    | "/admin/stripe"
    | "/admin/paddle"
    | "/admin/polar"
    | "/admin/creem"
    | "/admin/dodo"
    | "/admin/waffo"
    | "/admin/app-store"
    | "/admin/google-play"
    | "/admin/revenuecat";
  docsUrl: string;
};

const PROVIDERS: { readonly [P in BillingProvider]: BillingProviderInfo<P> } = {
  stripe: {
    id: "stripe",
    label: "Stripe",
    shortLabel: "Stripe",
    tracking: "web",
    defaultPlatforms: ["web"],
    appStore: null,
    adminPath: "/admin/stripe",
    docsUrl: DOCS.stripeGuide,
  },
  paddle: {
    id: "paddle",
    label: "Paddle",
    shortLabel: "Paddle",
    tracking: "web",
    defaultPlatforms: ["web"],
    appStore: null,
    adminPath: "/admin/paddle",
    docsUrl: DOCS.paddleGuide,
  },
  polar: {
    id: "polar",
    label: "Polar",
    shortLabel: "Polar",
    tracking: "web",
    defaultPlatforms: ["web"],
    appStore: null,
    adminPath: "/admin/polar",
    docsUrl: DOCS.polarGuide,
  },
  creem: {
    id: "creem",
    label: "Creem",
    shortLabel: "Creem",
    tracking: "web",
    defaultPlatforms: ["web"],
    appStore: null,
    adminPath: "/admin/creem",
    docsUrl: DOCS.creemGuide,
  },
  dodo: {
    id: "dodo",
    label: "Dodo Payments",
    shortLabel: "Dodo Payments",
    tracking: "web",
    defaultPlatforms: ["web"],
    appStore: null,
    adminPath: "/admin/dodo",
    docsUrl: DOCS.dodoGuide,
  },
  waffo: {
    id: "waffo",
    label: "Waffo Pancake",
    shortLabel: "Waffo Pancake",
    tracking: "web",
    defaultPlatforms: ["web"],
    appStore: null,
    adminPath: "/admin/waffo",
    docsUrl: DOCS.waffoGuide,
  },
  app_store: {
    id: "app_store",
    label: "Apple App Store",
    shortLabel: "iOS",
    tracking: "app",
    defaultPlatforms: ["ios"],
    appStore: "ios",
    adminPath: "/admin/app-store",
    docsUrl: DOCS.appStoreGuide,
  },
  google_play: {
    id: "google_play",
    label: "Google Play",
    shortLabel: "Android",
    tracking: "app",
    defaultPlatforms: ["android"],
    appStore: "android",
    adminPath: "/admin/google-play",
    docsUrl: DOCS.googlePlayGuide,
  },
  revenuecat: {
    id: "revenuecat",
    label: "RevenueCat",
    shortLabel: "RevenueCat",
    tracking: "app",
    defaultPlatforms: ["ios", "android"],
    appStore: null,
    adminPath: "/admin/revenuecat",
    docsUrl: DOCS.revenueCatGuide,
  },
};

/** Every billing provider, in display order. */
export const BILLING_PROVIDERS: readonly BillingProvider[] = billingProviderSchema.options;

/** The providers an app's purchase reports through (proven by an app event, not the snippet). */
export const APP_BILLING_PROVIDERS: BillingProvider[] = BILLING_PROVIDERS.filter(
  (provider) => PROVIDERS[provider].tracking === "app",
);

/**
 * The order in which a connected provider is preferred as "the one the owner uses" (the
 * Integrations menu, the onboarding tab): web first, then the cross-store one, then each store.
 */
export const BILLING_PROVIDER_PREFERENCE = [
  "stripe",
  "paddle",
  "polar",
  "creem",
  "dodo",
  "waffo",
  "revenuecat",
  "app_store",
  "google_play",
] as const satisfies readonly BillingProvider[];

export function billingProviderInfo<P extends BillingProvider>(
  provider: P,
): BillingProviderInfo<P> {
  return PROVIDERS[provider];
}

export function isBillingProvider(value: string | null | undefined): value is BillingProvider {
  return BILLING_PROVIDERS.some((provider) => provider === value);
}

/** One value per provider, compile-time checked for every BillingProvider. */
export function perBillingProvider<T>(
  fn: (provider: BillingProvider) => T,
): Record<BillingProvider, T> {
  return {
    stripe: fn("stripe"),
    paddle: fn("paddle"),
    polar: fn("polar"),
    creem: fn("creem"),
    dodo: fn("dodo"),
    waffo: fn("waffo"),
    app_store: fn("app_store"),
    google_play: fn("google_play"),
    revenuecat: fn("revenuecat"),
  };
}

/** Which providers are ready (connected and proven), per provider. */
export type BillingReadiness = Record<BillingProvider, boolean>;

/** The app store of a platform's apps. */
export function appStoreFor(platform: "ios" | "android"): BillingProvider | undefined {
  return BILLING_PROVIDERS.find((provider) => PROVIDERS[provider].appStore === platform);
}

/** The ready providers, most preferred first. */
export function readyBillingProviders(ready: BillingReadiness): BillingProvider[] {
  return BILLING_PROVIDER_PREFERENCE.filter((provider) => ready[provider]);
}

/** The provider the owner uses: the most preferred ready one, else the web default. */
export function primaryBillingProvider(ready: BillingReadiness): BillingProvider {
  return readyBillingProviders(ready)[0] ?? BILLING_PROVIDER_PREFERENCE[0];
}

/** The most preferred provider proven by this kind of tracking (a tab to open first). */
export function firstBillingProvider(tracking: "web" | "app"): BillingProvider {
  return (
    BILLING_PROVIDER_PREFERENCE.find((provider) => PROVIDERS[provider].tracking === tracking) ??
    BILLING_PROVIDER_PREFERENCE[0]
  );
}

/** Whether any ready provider is proven by this kind of tracking. */
export function hasReadyTracking(ready: BillingReadiness, tracking: "web" | "app"): boolean {
  return BILLING_PROVIDERS.some(
    (provider) => ready[provider] && PROVIDERS[provider].tracking === tracking,
  );
}

/** Only app stores are connected: tracking is proven by an app's purchase, not the snippet. */
export function isAppOnlyBilling(ready: BillingReadiness): boolean {
  return !hasReadyTracking(ready, "web") && hasReadyTracking(ready, "app");
}

/** The ready providers proven by this kind of tracking, most preferred first. */
export function readyBillingProvidersFor(
  ready: BillingReadiness,
  tracking: "web" | "app",
): BillingProvider[] {
  return readyBillingProviders(ready).filter(
    (provider) => PROVIDERS[provider].tracking === tracking,
  );
}

/**
 * Providers whose hosted links cannot carry the click id: a sale through one is credited by the
 * partner's discount code only.
 */
export const CODE_ONLY_LINK_PROVIDERS: readonly BillingProvider[] = ["waffo"];
