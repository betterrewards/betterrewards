import { currencyExponent, type PayeeMethod } from "@betterrewards/core";
import type { BillingPlatform } from "../../lib/provider-ids";
import { eq } from "drizzle-orm";
import type { Database } from "../db/index";
import { programWebProducts, webPrices } from "../db/schema/index";
import type { Env } from "../env";
import { BILLING_PLATFORMS } from "../billing/platforms";
import { instanceCapabilities } from "./instance-info";

export type PriceCandidate = {
  productId: string;
  currency: string;
  unitAmount: number | null;
  recurringInterval: string | null;
  recurringIntervalCount: number | null;
  active: boolean;
};

export type EstimatePriceDefault = {
  amountMajor: number;
  currency: string;
};

export const FALLBACK_ESTIMATE_PRICE: EstimatePriceDefault = {
  amountMajor: 50,
  currency: "usd",
};

/**
 * Picks a realistic default payment amount for the public earnings estimator from imported
 * Stripe catalog prices. Prefers active monthly prices (matching SaaS billing cycles) scoped to
 * the program's eligible products, choosing the upper median so two-tier catalogs default to the
 * higher tier rather than the entry plan; falls back to $50 USD when no catalog prices exist.
 */
export function pickDefaultEstimatePrice(
  prices: readonly PriceCandidate[],
  eligibleProductIds: readonly string[] = [],
): EstimatePriceDefault {
  const allowed = eligibleProductIds.length > 0 ? new Set(eligibleProductIds) : null;
  const active = prices.filter(
    (price): price is PriceCandidate & { unitAmount: number } =>
      price.active &&
      typeof price.unitAmount === "number" &&
      price.unitAmount > 0 &&
      (!allowed || allowed.has(price.productId)),
  );
  if (active.length === 0) return FALLBACK_ESTIMATE_PRICE;

  const monthly = active.filter((price) => price.recurringInterval === "month");
  const pool = monthly.length > 0 ? monthly : active;

  // Group by currency and pick the most frequent currency (preferring USD on a tie).
  const byCurrency = new Map<string, number[]>();
  for (const price of pool) {
    const code = price.currency.toLowerCase();
    const list = byCurrency.get(code) ?? [];
    const divisor =
      price.recurringInterval === "month" && (price.recurringIntervalCount ?? 1) > 1
        ? (price.recurringIntervalCount ?? 1)
        : 1;
    list.push(price.unitAmount / divisor);
    byCurrency.set(code, list);
  }

  let chosenCurrency = "usd";
  let chosenAmounts: number[] = [];
  for (const [currency, amounts] of byCurrency) {
    if (
      amounts.length > chosenAmounts.length ||
      (amounts.length === chosenAmounts.length && currency === "usd")
    ) {
      chosenCurrency = currency;
      chosenAmounts = amounts;
    }
  }
  if (chosenAmounts.length === 0) return FALLBACK_ESTIMATE_PRICE;

  const sorted = chosenAmounts.toSorted((a, b) => a - b);
  const mid = sorted[Math.floor(sorted.length / 2)];
  if (mid === undefined) return FALLBACK_ESTIMATE_PRICE;
  const factor = 10 ** currencyExponent(chosenCurrency);
  const major = Math.max(1, Math.round(mid / factor));
  return { amountMajor: major, currency: chosenCurrency };
}

export type PublicInstanceCapabilities = {
  autoApprove: boolean;
  payoutMethods: readonly PayeeMethod[];
  automatedPayouts: boolean;
  platforms: readonly BillingPlatform[];
};

/** Public-safe summary of how this instance tracks conversions and pays partners. */
export async function readPublicInstanceCapabilities(
  db: Database,
  env: Env,
): Promise<PublicInstanceCapabilities> {
  const snapshot = await instanceCapabilities(db, env);
  const platformSet = new Set<BillingPlatform>();
  for (const integration of snapshot.billing) {
    for (const platform of integration.platforms) platformSet.add(platform);
  }
  const platforms = BILLING_PLATFORMS.filter((platform) => platformSet.has(platform));
  return {
    autoApprove: snapshot.autoApprovePartners,
    payoutMethods: snapshot.payouts.methods,
    automatedPayouts: snapshot.payouts.automatedProviders.length > 0,
    platforms,
  };
}

/** Loads active catalog prices and per-program product scopes to seed estimator defaults. */
export async function readPublicPriceContext(db: Database): Promise<{
  prices: PriceCandidate[];
  eligibleByProgram: Map<string, string[]>;
}> {
  const [prices, eligibleRows] = await Promise.all([
    db
      .select({
        productId: webPrices.productId,
        currency: webPrices.currency,
        unitAmount: webPrices.unitAmount,
        recurringInterval: webPrices.recurringInterval,
        recurringIntervalCount: webPrices.recurringIntervalCount,
        active: webPrices.active,
      })
      .from(webPrices)
      .where(eq(webPrices.active, true)),
    db
      .select({
        programId: programWebProducts.programId,
        productId: programWebProducts.productId,
      })
      .from(programWebProducts),
  ]);
  const eligibleByProgram = new Map<string, string[]>();
  for (const row of eligibleRows) {
    const list = eligibleByProgram.get(row.programId) ?? [];
    list.push(row.productId);
    eligibleByProgram.set(row.programId, list);
  }
  return { prices, eligibleByProgram };
}
