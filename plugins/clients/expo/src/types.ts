export type AttributionModel = "last_click" | "first_click";

export type MobilePlatform = "ios" | "android";

export type PromotionCode = {
  code: string;
  id: string;
};

export type MobileOffers = {
  /** The App Store product to sell referred customers (one product, or the owner's setting). */
  appStoreOfferId: string | null;
  /** The Google Play offer for referred customers (one base plan, or the owner's setting). */
  googlePlayOfferId: string | null;
  /** Per App Store product: the referral product whose introductory offer has the discount. */
  appStore?: { productId: string; referralProductId: string }[];
  /** Per Google Play base plan: the developer-determined offer with the discount. */
  googlePlay?: { productId: string; basePlanId: string; offerId: string }[];
};

/** Which product the paywall is about to sell, to pick that product's referral offer. */
export type PurchaseAttributionParams = {
  platform?: MobilePlatform;
  /** Overrides the offer the instance reports. */
  offerId?: string;
  /** App Store product id, or Google Play subscription product id. */
  productId?: string;
  /** Google Play base plan id (with `productId`). */
  basePlanId?: string;
};

export type Referral = {
  partner: { name: string };
  discount: {
    percentOff: number;
    duration: "once" | "repeating";
    months: number | null;
  } | null;
  promotionCode: PromotionCode | null;
  mobileOffers?: MobileOffers;
};

export type StoredAttribution = {
  clickId: string;
  expiresAt: number;
  attribution: AttributionModel;
  /** The app user id the instance has bound to `clickId`; absent until a binding succeeds. */
  boundAccount?: string;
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
  /** React Native resolves `null` or `undefined` when the app was not opened by a link. */
  getInitialURL(): Promise<string | null | undefined>;
  addEventListener(
    type: "url",
    listener: (event: { url: string }) => void,
  ): { remove(): void } | (() => void);
};

/** Structural type matching `react-native-purchases` (`Purchases`) for automatic attribute sync. */
export type RevenueCatLike = {
  setAttributes(attributes: Record<string, string | null>): Promise<void> | void;
};

/**
 * What a paywall needs for a referred purchase. It leaves StoreKit `appAccountToken` and Play
 * `obfuscatedAccountId` to the app: bind the app's own user id with `identify` instead.
 */
export type IOSPurchaseAttribution = {
  platform: "ios";
  clickId: string | null;
  referral: Referral | null;
  /**
   * The App Store product to sell instead: the referral product of `productId`
   * (`mobileOffers.appStore`), else `mobileOffers.appStoreOfferId`, unless overridden.
   */
  offerId: string | null;
};

export type AndroidPurchaseAttribution = {
  platform: "android";
  clickId: string | null;
  referral: Referral | null;
  /**
   * The Google Play developer-determined offer for `productId` / `basePlanId`
   * (`mobileOffers.googlePlay`), else `mobileOffers.googlePlayOfferId`, unless overridden.
   */
  offerId: string | null;
};

export type PurchaseAttribution = IOSPurchaseAttribution | AndroidPurchaseAttribution;

export type ConversionReportInput =
  | {
      platform?: "ios";
      /** StoreKit 2 numeric Transaction.id */
      transactionId: string;
      /** The app's user UUID it passes to StoreKit `appAccountToken`. Defaults to the one given to `identify`. */
      userId?: string;
      /** Optional explicit attribution/click id override (auto-read from storage when `userId` is set). */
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
      /** The app's user id it passes to Play `obfuscatedAccountId`. Defaults to the one given to `identify`. */
      userId?: string;
      /** Optional explicit attribution/click id override (auto-read from storage when `userId` is set). */
      attributionId?: string;
    };

/** Why a code was not applied. */
export type ApplyCodeFailure =
  /** Empty, or neither a code nor a partner's link and longer than 64 characters. */
  | "invalid_code"
  /** No active partner code by that name. */
  | "unknown_code"
  | "rate_limited"
  /** Offline or timed out: the code may be fine, try again. */
  | "network_error"
  | "server_error";

export type ApplyCodeResult =
  | {
      ok: true;
      /** The attribution id now stored on the device. */
      attributionId: string;
      referral: Referral | null;
      /** Whether the instance bound the app's user id to it in the same request. */
      bound: boolean;
    }
  | {
      ok: false;
      reason: ApplyCodeFailure;
      /** The attribution id still stored on the device, if any. */
      attributionId: string | null;
    };

/** `applyCode`'s result for the link the user copied, with its code to show in the code field. */
export type ApplyCopiedLinkResult = ApplyCodeResult & { code: string };

export type IdentifyResult =
  | {
      ok: true;
      /**
       * False when there is no attribution yet (the user id is bound to the next one), or when the
       * instance kept the user's newer click, or a first click still in its window.
       */
      bound: boolean;
    }
  | {
      ok: false;
      reason:
        | "invalid_account"
        /** Neither the native module nor the `platform` option says iOS or Android. */
        | "unknown_platform"
        | "unknown_attribution"
        | "rate_limited"
        | "network_error"
        | "server_error";
    };

export type ConversionReportResult = {
  ok: boolean;
  /** The instance's outcome, e.g. "earned" or "unattributed". */
  result?: string;
  /**
   * Why: the outcome's reason when `ok`, else the instance's error code (e.g.
   * "transaction_not_found", "not_configured") or "rate_limited" / "network_error" /
   * "server_error". A report without an answer is sent again on the next start.
   */
  reason?: string;
};

export type BetterRewardsExpoOptions = {
  /** Base URL of your self-hosted betterrewards instance, e.g. https://rewards.your-app.com */
  instanceUrl: string;
  /** Query parameters accepted as referral codes; `via` is always checked first. */
  params?: readonly string[];
  /**
   * Short-link domains (the instance's TRACKING_DOMAIN, e.g. "go.acme.com"). A Universal Link or
   * App Link `https://<domain>/<code>` that opens the app is recorded as a click on that code.
   * Defaults to the Config Plugin's `trackingDomain`.
   */
  linkDomains?: readonly string[];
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
