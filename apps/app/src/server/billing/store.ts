import { appStoreFor } from "../../lib/billing-providers";
import type { ReferralDiscount, StoreOfferPlan } from "../../lib/referral-discount";
import type { Database } from "../db/index";
import type { programStoreOffers, storeProducts } from "../db/schema/index";
import { storeProvider } from "../db/schema/store";

// The app stores (App Store, Google Play): what a billing connector with a `store` capability
// offers the catalog import (`services/store-catalog.ts`) and the offer sync
// (`services/store-offers.ts`). Each store implements it in its own folder (`store.ts`); this
// file holds the contract and what every store shares.

/** The stores a catalog can be imported from (`store_products.provider`). */
export type StoreProvider = (typeof storeProvider.enumValues)[number];
export const STORE_PROVIDERS: readonly StoreProvider[] = storeProvider.enumValues;

/** The store a platform's apps are sold in. */
export function storeForPlatform(platform: "ios" | "android"): StoreProvider | undefined {
  return STORE_PROVIDERS.find((provider) => provider === appStoreFor(platform));
}

/** One value per store, compile-time checked for every StoreProvider. */
export function perStoreProvider<T>(fn: (provider: StoreProvider) => T): Record<StoreProvider, T> {
  return { apple_iap: fn("apple_iap"), google_play: fn("google_play") };
}

export type StoreProductRow = typeof storeProducts.$inferSelect;
export type StoreOfferRow = typeof programStoreOffers.$inferSelect;

/** One subscription (App Store) or base plan (Google Play) as `store_products` keeps it. */
export type ImportedProduct = {
  productId: string;
  basePlanId: string;
  name: string;
  groupName: string | null;
  billingPeriod: string | null;
  referencePriceMinor: number | null;
  referenceCurrency: string | null;
  externalRef: string | null;
  active: boolean;
};

/** What creating a store's offer for one product left there. */
export type StoreOfferOutcome = {
  /** The offer's id where the store names it (Google Play). */
  externalOfferId: string | null;
  /** Ids of what was made, one per territory where the store needs that (App Store). */
  externalIds: string[];
  /** Shown to the owner (territories, price mismatches…). */
  details: Record<string, unknown>;
  /** Made only in part, or not at all, and why. */
  failed: { code: StoreErrorCode; message: string } | null;
};

/** A connected store's API, as the catalog import and the offer sync use it. */
export type StoreApi = {
  /** Every subscription product the store sells, as `store_products` rows. */
  listProducts(): Promise<ImportedProduct[]>;
  /** Makes (or confirms) the offer for one selected product. */
  createOffer(input: {
    programSlug: string;
    /** The discount in basis points. */
    bps: number;
    plan: Extract<StoreOfferPlan, { ok: true }>;
    selection: StoreProductRow;
    /** The product the offer goes on (see `StoreOffers.target`). */
    target: StoreProductRow;
    /** YYYY-MM-DD, for prices current today. */
    today: string;
  }): Promise<StoreOfferOutcome>;
  /** Takes down what an earlier sync made; already gone counts as done. */
  removeOffer(row: StoreOfferRow): Promise<void>;
};

/** How a store mirrors a program's discount: known without connecting to it. */
export type StoreOffers = {
  /**
   * The product the offer is made on: the selected product (Google Play), or the referral
   * product chosen with it (App Store). Null when this selection cannot have an offer.
   */
  target(selection: StoreProductRow, referral: StoreProductRow | null): StoreProductRow | null;
  /** Whether a selection is made with a separate referral product (App Store). */
  usesReferralProduct: boolean;
  /** Why nothing can be made while the store is not connected, in the owner's terms. */
  notConnected: string;
  /** How the discount's terms map onto the target's billing periods in this store. */
  plan(
    terms: ReferralDiscount,
    selection: StoreProductRow,
    target: StoreProductRow | null,
  ): StoreOfferPlan;
  /** An offer made for other terms that is still the right one (it is then kept, not remade). */
  stillCurrent?(
    existing: StoreOfferRow,
    input: {
      programSlug: string;
      bps: number;
      plan: Extract<StoreOfferPlan, { ok: true }>;
      selection: StoreProductRow;
    },
  ): boolean;
};

/** The `store` capability of a billing connector. */
export type StoreCapability<Env> = {
  offers: StoreOffers;
  /** The store's API with the saved connection; null until it is set up. */
  open(
    db: Database,
    env: Env,
    options?: { fetch?: typeof fetch; now?: () => Date },
  ): Promise<StoreApi | null>;
  /** The app's identifier in this store (bundle id, package name), to suggest on the app link page. */
  appIdentifier(db: Database, env: Env): Promise<string | null>;
};

/** The connected stores' APIs, by store; tests pass fakes. */
export type StoreApis = Partial<Record<StoreProvider, StoreApi>>;

/**
 * Why an offer is not live, for the admin: the UI words each code in the owner's language and
 * shows the store's own message under it. Plan reasons (`discount_forever`…) mean "not possible".
 */
export type StoreErrorCode =
  | "not_connected"
  | "permission"
  | "duration_unsupported"
  | "catalog_stale"
  | "referral_no_prices"
  | "no_territory"
  | "territories_failed"
  | "take_down_failed"
  | "rate_limited"
  | "store_unavailable"
  | "invalid_request"
  | "unknown"
  | Extract<StoreOfferPlan, { ok: false }>["reason"];

/** A failure the sync itself detects, with its code. */
export class StoreSyncError extends Error {
  constructor(
    readonly code: StoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "StoreSyncError";
  }
}

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** The HTTP status a store API error carries (both stores' clients put it on `status`). */
function statusOf(error: unknown): number | null {
  if (!(error instanceof Error) || !("status" in error)) return null;
  return typeof error.status === "number" ? error.status : null;
}

/** The code for a failure: the sync's own, or one read from the store's answer. */
export function classifyStoreError(error: unknown): StoreErrorCode {
  if (error instanceof StoreSyncError) return error.code;
  const status = statusOf(error);
  const text = errorMessage(error);
  if (
    status === 401 ||
    status === 403 ||
    /does not have permission|NOT_AUTHORIZED|FORBIDDEN/i.test(text)
  ) {
    return "permission";
  }
  if (status === 429) return "rate_limited";
  if (status !== null && status >= 500) return "store_unavailable";
  if (/duration/i.test(text) && /not supported|does not match/i.test(text)) {
    return "duration_unsupported";
  }
  if (status === 400 || status === 404 || status === 409 || status === 422)
    return "invalid_request";
  return "unknown";
}
