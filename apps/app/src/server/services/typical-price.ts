import { currencyExponent } from "@betterrewards/core";
import { eq } from "drizzle-orm";
import type { Database } from "../db/index";
import { programWebProducts, webPrices } from "../db/schema/index";

// What a customer of a program typically pays on the web, for telling partners what they can earn.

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
 * A typical price of the program, in minor units: what the earnings estimator starts from and the
 * start email counts with. Prefers active monthly prices (matching SaaS billing cycles) scoped to
 * the program's eligible products, in the currency most of them use, choosing the upper median so
 * two-tier catalogs default to the higher tier rather than the entry plan. Null without prices.
 */
export function typicalPrice(
  prices: readonly PriceCandidate[],
  eligibleProductIds: readonly string[] = [],
): { amount: number; currency: string; monthly: boolean } | null {
  const allowed = eligibleProductIds.length > 0 ? new Set(eligibleProductIds) : null;
  const active = prices.filter(
    (price): price is PriceCandidate & { unitAmount: number } =>
      price.active &&
      typeof price.unitAmount === "number" &&
      price.unitAmount > 0 &&
      (!allowed || allowed.has(price.productId)),
  );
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

  let currency = "usd";
  let amounts: number[] = [];
  for (const [candidate, list] of byCurrency) {
    if (list.length > amounts.length || (list.length === amounts.length && candidate === "usd")) {
      currency = candidate;
      amounts = list;
    }
  }
  const sorted = amounts.toSorted((a, b) => a - b);
  const amount = sorted[Math.floor(sorted.length / 2)];
  return amount === undefined ? null : { amount, currency, monthly: monthly.length > 0 };
}

/** The estimator's default payment, in whole major units; $50 USD when no catalog prices exist. */
export function pickDefaultEstimatePrice(
  prices: readonly PriceCandidate[],
  eligibleProductIds: readonly string[] = [],
): EstimatePriceDefault {
  const price = typicalPrice(prices, eligibleProductIds);
  if (!price) return FALLBACK_ESTIMATE_PRICE;
  const factor = 10 ** currencyExponent(price.currency);
  return {
    amountMajor: Math.max(1, Math.round(price.amount / factor)),
    currency: price.currency,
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
