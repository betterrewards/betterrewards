export type AttributionModel = "last_click" | "first_click";

export type MobilePlatform = "ios" | "android";

export type PromotionCode = {
  code: string;
  id: string;
};

export type MobileOffers = {
  appleOfferId: string | null;
  googlePlayOfferId: string | null;
};

export type ApplePromotionalOfferSignature = {
  keyId: string;
  offerId: string;
  productId: string;
  appAccountToken: string;
  nonce: string;
  timestamp: number;
  signature: string;
};

export type Referral = {
  partner: { name: string };
  discount: {
    percentOff: number;
    duration: "once" | "forever" | "repeating";
    months: number | null;
  } | null;
  promotionCode: PromotionCode | null;
  mobileOffers?: MobileOffers;
};

export type StoredAttribution = {
  clickId: string;
  expiresAt: number;
  attribution: AttributionModel;
  /** Optional StoreKit 2 UUID or Google Play obfuscatedAccountId bound to this click. */
  accountToken?: string;
};

export type PlayInstallReferrer = {
  installReferrer: string;
  referrerClickTimestampSeconds?: number;
  installBeginTimestampSeconds?: number;
};

export type BetterRewardsExpoOptions = {
  /** Base URL of your self-hosted betterrewards instance, e.g. https://rewards.your-app.com */
  instanceUrl: string;
  /** Query parameters accepted as referral codes; `via` is always checked first. */
  params?: readonly string[];
  /** Persistent key-value adapter (pass expo-secure-store / AsyncStorage wrapper in React Native). */
  storage?: AttributionStorage;
  /** Custom fetch implementation (useful for testing). */
  fetch?: typeof fetch;
  /** Request timeout in milliseconds (default: 4000). */
  timeoutMs?: number;
  /** Clock function returning epoch milliseconds (default: Date.now). */
  now?: () => number;
};

export type AttributionStorage = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem(key: string): Promise<void> | void;
};
