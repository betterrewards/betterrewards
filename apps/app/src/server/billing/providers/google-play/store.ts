import {
  createGooglePlayClient,
  type GooglePlayCatalogClient,
  googlePlayMoneyToMinor,
  type GooglePlaySubscriptionProduct,
} from "@betterrewards/google-play";
import { googlePlayOfferPlan } from "../../../../lib/referral-discount";
import type { Database } from "../../../db/index";
import { type StoreApi, type StoreCapability, StoreSyncError } from "../../store";
import { type GooglePlayEnv, readGooglePlayConfig } from "./config";

// Google Play as a store (`billing/store.ts`): its base plans through the Play Developer API,
// and a program's discount as a developer-determined offer on the product's base plan
// (`br-<slug>-<bps>-<n>`), one phase of the base plan's billing period with the program's
// percentage off, activated.

/** Google Play offer ids: lowercase letters, digits and hyphens, at most 63 characters. */
export function googlePlayOfferId(slug: string, bps: number, periods: number): string {
  const suffix = `-${bps}-${periods}`;
  const base = `br-${slug.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}`
    .slice(0, 63 - suffix.length)
    .replace(/-+$/, "");
  return `${base}${suffix}`;
}

/** Google Play's API around a client (the saved connection's, or a fake in tests). */
export function googlePlayStoreApi(client: GooglePlayCatalogClient): StoreApi {
  // Read once per sync: every base plan of an offer sync comes from the same catalog.
  let catalog: Promise<GooglePlaySubscriptionProduct[]> | null = null;
  const subscriptions = () => (catalog ??= client.listSubscriptions());
  return {
    async listProducts() {
      return (await client.listSubscriptions()).flatMap((sub) =>
        sub.basePlans.map((plan) => ({
          productId: sub.productId,
          basePlanId: plan.basePlanId,
          name: sub.name,
          groupName: sub.productId,
          billingPeriod: plan.billingPeriod,
          referencePriceMinor: plan.referencePrice
            ? googlePlayMoneyToMinor(plan.referencePrice.price)
            : null,
          referenceCurrency: plan.referencePrice?.price.currencyCode.toLowerCase() ?? null,
          externalRef: null,
          active: plan.state === "ACTIVE",
        })),
      );
    },

    /** Creates (or confirms) the Play offer for one base plan. */
    async createOffer({ programSlug, bps, plan, selection: product }) {
      const offerId = googlePlayOfferId(programSlug, bps, plan.periods);
      let offer = await client.getOffer(product.productId, product.basePlanId, offerId);
      if (!offer) {
        const basePlan = (await subscriptions())
          .find((sub) => sub.productId === product.productId)
          ?.basePlans.find((candidate) => candidate.basePlanId === product.basePlanId);
        if (!basePlan || basePlan.regionCodes.length === 0) {
          throw new StoreSyncError(
            "catalog_stale",
            "The base plan is no longer in Google Play, or is sold in no region",
          );
        }
        offer = await client.createDiscountOffer({
          productId: product.productId,
          basePlanId: product.basePlanId,
          offerId,
          regionsVersion: await client.getRegionsVersion(),
          regionCodes: basePlan.regionCodes,
          phase: {
            duration: plan.duration,
            recurrenceCount: plan.periods,
            relativeDiscount: bps / 10_000,
          },
          tags: ["betterrewards"],
        });
      }
      if (offer.state !== "ACTIVE") {
        await client.activateOffer(product.productId, product.basePlanId, offerId);
      }
      return { externalOfferId: offerId, externalIds: [], details: {}, failed: null };
    },

    async removeOffer(row) {
      if (!row.externalOfferId || !row.targetProductId) return;
      const basePlanId = row.targetBasePlanId ?? "";
      const offer = await client.getOffer(row.targetProductId, basePlanId, row.externalOfferId);
      if (offer?.state === "ACTIVE") {
        await client.deactivateOffer(row.targetProductId, basePlanId, row.externalOfferId);
      }
    },
  };
}

/**
 * The Play Developer API with the saved service account (Play Console: manage store presence,
 * to write offers); null until it is set.
 */
export async function googlePlayStoreClient(
  db: Database,
  env: GooglePlayEnv,
  options: { fetch?: typeof fetch; now?: () => Date } = {},
): Promise<GooglePlayCatalogClient | null> {
  const google = await readGooglePlayConfig(db, env);
  if (!google.packageName || !google.serviceAccount) return null;
  return createGooglePlayClient({
    packageName: google.packageName,
    serviceAccount: google.serviceAccount,
    fetch: options.fetch,
    now: options.now,
  });
}

export const googlePlayStore: StoreCapability<GooglePlayEnv> = {
  offers: {
    target: (selection) => selection,
    usesReferralProduct: false,
    notConnected: "Google Play is not connected",
    plan: (terms, selection) => googlePlayOfferPlan(terms, selection.billingPeriod),
    // Play offer ids are deterministic: one made for these terms on this base plan stays.
    stillCurrent: (existing, { programSlug, bps, plan, selection }) =>
      existing.externalOfferId === googlePlayOfferId(programSlug, bps, plan.periods) &&
      existing.targetProductId === selection.productId &&
      existing.targetBasePlanId === selection.basePlanId,
  },
  async open(db, env, options) {
    const client = await googlePlayStoreClient(db, env, options);
    return client ? googlePlayStoreApi(client) : null;
  },
  appIdentifier: async (db, env) => (await readGooglePlayConfig(db, env)).packageName,
};
