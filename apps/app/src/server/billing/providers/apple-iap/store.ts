import { currencyExponent, parseMajorUnits } from "@betterrewards/core";
import {
  AppStoreConnectApiError,
  type AppStoreConnectClient,
  type AppStoreIntroductoryOffer,
  createAppStoreConnectClient,
} from "@betterrewards/apple-iap";
import {
  type AppleOfferDuration,
  appleSubscriptionPeriod,
  appStoreOfferPlan,
} from "../../../../lib/referral-discount";
import {
  classifyStoreError,
  errorMessage,
  type ImportedProduct,
  type StoreApi,
  type StoreCapability,
  type StoreOfferOutcome,
  StoreSyncError,
} from "../../store";
import type { Database } from "../../../db/index";
import { type AppleIapEnv, readAppleIapConfig } from "./config";

// The App Store as a store (`billing/store.ts`): its subscriptions through the App Store Connect
// API (Team key), and a program's discount as Pay As You Go introductory offers on the program's
// referral product, one per territory, priced at the highest price point at or below the
// discounted price. Territories where the referral product already has an introductory offer
// the instance did not make are left alone and reported.

/** The App Store Connect API for one app. */
export type AppleStoreClient = { client: AppStoreConnectClient; bundleId: string };

const REMOVED_STATES = new Set(["DEVELOPER_REMOVED_FROM_SALE", "REMOVED_FROM_SALE"]);

/** "19.99" USD → 1999, even when the store gives more decimals than the currency has. */
function toMinor(price: string, currency: string): number | null {
  const exact = parseMajorUnits(price, currency);
  if (exact !== null) return exact;
  const value = Number(price);
  return Number.isFinite(value) ? Math.round(value * 10 ** currencyExponent(currency)) : null;
}

const APPLE_DURATIONS: readonly AppleOfferDuration[] = [
  "ONE_WEEK",
  "ONE_MONTH",
  "TWO_MONTHS",
  "THREE_MONTHS",
  "SIX_MONTHS",
  "ONE_YEAR",
];

/** A plan's duration as the App Store names it (plans for the App Store are made in its terms). */
function appStoreDuration(duration: string): AppleOfferDuration {
  const found = APPLE_DURATIONS.find((candidate) => candidate === duration);
  if (!found) {
    throw new StoreSyncError("duration_unsupported", `The App Store has no ${duration} offer`);
  }
  return found;
}

/** Highest price point at or below `target` and below the regular price. */
export function pickPricePoint(
  points: readonly { id: string; customerPrice: string }[],
  regular: number,
  target: number,
): { id: string; price: number } | null {
  let best: { id: string; price: number } | null = null;
  for (const point of points) {
    const price = Number(point.customerPrice);
    if (!Number.isFinite(price) || price > target + 1e-9 || price >= regular) continue;
    if (!best || price > best.price) best = { id: point.id, price };
  }
  return best;
}

/** The App Store's API around a client (the saved connection's, or a fake in tests). */
export function appleStoreApi({ client, bundleId }: AppleStoreClient): StoreApi {
  return {
    async listProducts() {
      const appId = await client.findAppId(bundleId);
      if (!appId) {
        throw new Error(
          `No app with bundle id ${bundleId} is visible to this App Store Connect key`,
        );
      }
      const subscriptions = await client.listSubscriptions(appId);
      const out: ImportedProduct[] = [];
      for (const sub of subscriptions) {
        const prices = await client.listCurrentPrices(sub.id);
        const reference = prices.find((price) => price.territory === "USA") ?? prices[0];
        const currency = reference?.currency?.toLowerCase() ?? null;
        out.push({
          productId: sub.productId,
          basePlanId: "",
          name: sub.name,
          groupName: sub.groupName,
          billingPeriod: appleSubscriptionPeriod(sub.period),
          referencePriceMinor:
            reference && currency ? toMinor(reference.customerPrice, currency) : null,
          referenceCurrency: currency,
          externalRef: sub.id,
          active: !REMOVED_STATES.has(sub.state ?? ""),
        });
      }
      return out;
    },

    /** Introductory offers on the referral product, one per territory it is sold in. */
    async createOffer({ bps, plan, selection: main, target: referral, today }) {
      if (!referral.externalRef) {
        throw new StoreSyncError("catalog_stale", "Import the App Store catalog again");
      }
      const [prices, mainPrices, existing] = await Promise.all([
        client.listCurrentPrices(referral.externalRef, today),
        main.externalRef ? client.listCurrentPrices(main.externalRef, today) : Promise.resolve([]),
        client.listIntroductoryOffers(referral.externalRef),
      ]);
      if (prices.length === 0) {
        throw new StoreSyncError("referral_no_prices", "The referral product has no prices yet");
      }

      const live = (offer: AppStoreIntroductoryOffer) => !offer.endDate || offer.endDate >= today;
      const taken = new Set(
        existing.flatMap((offer) => (offer.territory && live(offer) ? [offer.territory] : [])),
      );
      const mainByTerritory = new Map(
        mainPrices.map((price) => [price.territory, price.customerPrice]),
      );
      const priceMismatch = prices
        .filter((price) => {
          const other = mainByTerritory.get(price.territory);
          return other !== undefined && Number(other) !== Number(price.customerPrice);
        })
        .map((price) => price.territory);

      const toPrice = prices.filter((price) => !taken.has(price.territory));
      const points = await client.listPricePoints(
        referral.externalRef,
        toPrice.map((price) => price.territory),
      );
      const pointsByTerritory = new Map<string, { id: string; customerPrice: string }[]>();
      for (const point of points) {
        const list = pointsByTerritory.get(point.territory) ?? [];
        list.push(point);
        pointsByTerritory.set(point.territory, list);
      }

      const ids: string[] = [];
      const noLowerPrice: string[] = [];
      const failedTerritories: string[] = [];
      let firstError: unknown = null;
      let minOff = Number.POSITIVE_INFINITY;
      let maxOff = 0;
      for (const price of toPrice) {
        const regular = Number(price.customerPrice);
        const point = pickPricePoint(
          pointsByTerritory.get(price.territory) ?? [],
          regular,
          regular * (1 - bps / 10_000),
        );
        if (!point) {
          noLowerPrice.push(price.territory);
          continue;
        }
        try {
          const created = await client.createIntroductoryOffer({
            subscriptionId: referral.externalRef,
            territory: price.territory,
            offerMode: "PAY_AS_YOU_GO",
            // The plan was made by `appleStore.offers.plan`, in App Store durations.
            duration: appStoreDuration(plan.duration),
            numberOfPeriods: plan.periods,
            pricePointId: point.id,
          });
          ids.push(created.id);
          const off = regular > 0 ? Math.round((1 - point.price / regular) * 1000) / 10 : 0;
          minOff = Math.min(minOff, off);
          maxOff = Math.max(maxOff, off);
        } catch (error) {
          failedTerritories.push(price.territory);
          firstError ??= error;
        }
      }
      const outcome: StoreOfferOutcome = {
        externalOfferId: null,
        externalIds: ids,
        failed:
          failedTerritories.length > 0
            ? {
                // Every territory failed the same way (say, a permission): that is the reason.
                code: ids.length === 0 ? classifyStoreError(firstError) : "territories_failed",
                message: `${failedTerritories.length} territories failed: ${errorMessage(firstError)}`,
              }
            : ids.length === 0
              ? { code: "no_territory", message: "No territory could be given the offer" }
              : null,
        details: {
          territories: ids.length,
          otherOffer: [...taken].toSorted(),
          noLowerPrice,
          failedTerritories,
          priceMismatch,
          percentOffRange: ids.length > 0 ? [minOff, maxOff] : null,
        },
      };
      return outcome;
    },

    async removeOffer(row) {
      for (const id of row.externalIds) {
        try {
          await client.deleteIntroductoryOffer(id);
        } catch (error) {
          // Already gone (deleted in App Store Connect) is what we wanted.
          if (!(error instanceof AppStoreConnectApiError && error.status === 404)) throw error;
        }
      }
    },
  };
}

/** The App Store connection's API client; null until the API key and bundle id are set. */
export async function appleStoreClient(
  db: Database,
  env: AppleIapEnv,
  options: { fetch?: typeof fetch; now?: () => Date } = {},
): Promise<AppleStoreClient | null> {
  const apple = await readAppleIapConfig(db, env);
  if (!apple.key || !apple.bundleId) return null;
  return {
    bundleId: apple.bundleId,
    client: createAppStoreConnectClient({ ...apple.key, fetch: options.fetch, now: options.now }),
  };
}

export const appleStore: StoreCapability<AppleIapEnv> = {
  offers: {
    // The introductory offer goes to everyone who buys the product it is on, so it is made on
    // a separate referral product that only partners' customers are sent to.
    target: (_selection, referral) => referral,
    usesReferralProduct: true,
    notConnected: "Add an App Store Connect API key to manage introductory offers",
    plan: (terms, _selection, target) => appStoreOfferPlan(terms, target?.billingPeriod ?? null),
  },
  async open(db, env, options) {
    const client = await appleStoreClient(db, env, options);
    return client ? appleStoreApi(client) : null;
  },
  appIdentifier: async (db, env) => (await readAppleIapConfig(db, env)).bundleId,
};
