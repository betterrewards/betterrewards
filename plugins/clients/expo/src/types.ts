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

/** Structural type matching `expo-secure-store` so it can be passed directly as `storage`. */
export type SecureStoreLike = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
};

/** Structural type matching `react-native`'s `Linking` or `expo-linking`. */
export type LinkingLike = {
  getInitialURL(): Promise<string | null>;
  addEventListener(
    type: "url",
    listener: (event: { url: string }) => void,
  ): { remove(): void } | (() => void);
};

/** Structural type matching `react-native-purchases` (`Purchases`) for automatic attribute sync. */
export type RevenueCatLike = {
  setAttributes(attributes: Record<string, string | null>): Promise<void> | void;
};

export type IOSPurchaseAttribution = {
  platform: "ios";
  clickId: string | null;
  referral: Referral | null;
  appAccountToken: string | null;
  promotionalOffer: ApplePromotionalOfferSignature | null;
};

export type AndroidPurchaseAttribution = {
  platform: "android";
  clickId: string | null;
  referral: Referral | null;
  obfuscatedAccountId: string | null;
  offerId: string | null;
};

export type PurchaseAttribution = IOSPurchaseAttribution | AndroidPurchaseAttribution;

export type ConversionReportInput =
  | {
      platform?: "ios";
      /** StoreKit 2 numeric Transaction.id */
      transactionId: string;
      /** Optional app-managed user UUID passed into StoreKit `appAccountToken` when occupied. */
      externalAccountId?: string;
      /** Optional explicit attribution/click id override (auto-read from storage when `externalAccountId` is set). */
      attributionId?: string;
    }
  | {
      platform?: "android";
      /** Google Play Billing Purchase.purchaseToken */
      purchaseToken: string;
      /** Optional product / SKU id (required when purchaseKind === "one_time"). */
      productId?: string;
      /** Defaults to "subscription". */
      purchaseKind?: "subscription" | "one_time";
      /** Optional app-managed user id passed into Play `obfuscatedAccountId` when occupied. */
      externalAccountId?: string;
      /** Optional explicit attribution/click id override (auto-read from storage when `externalAccountId` is set). */
      attributionId?: string;
    };

export type ConversionReportResult = {
  ok: boolean;
  result?: string;
  reason?: string;
};

export type BetterRewardsExpoOptions = {
  /** Base URL of your self-hosted betterrewards instance, e.g. https://rewards.your-app.com */
  instanceUrl: string;
  /** Query parameters accepted as referral codes; `via` is always checked first. */
  params?: readonly string[];
  /**
   * Persistent storage. Omit to auto-detect Expo SecureStore, pass `expo-secure-store` directly,
   * or pass a custom `getItem` / `setItem` / `removeItem` adapter (such as AsyncStorage).
   */
  storage?: AttributionStorage | SecureStoreLike;
  /** Default mobile platform when running outside the native Expo module (e.g. tests). */
  platform?: MobilePlatform;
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
