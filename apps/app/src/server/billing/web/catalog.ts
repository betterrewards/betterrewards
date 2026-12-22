import { and, asc, eq, notInArray, sql } from "drizzle-orm";
import type { Database } from "../../db/index";
import { webPrices, webProducts } from "../../db/schema/index";
import type { WebBillingProvider } from "./credentials";

export type WebCatalogPrice = {
  id: string;
  currency: string;
  unitAmount: number | null;
  interval: string | null;
  intervalCount: number | null;
  active: boolean;
};

export type WebCatalogProduct = {
  id: string;
  name: string;
  active: boolean;
  prices: WebCatalogPrice[];
};

/**
 * Imports one web provider's products and prices into the shared catalog. Only that provider's
 * rows are upserted or deactivated, so importing Stripe never touches another provider's products.
 */
export async function importWebCatalog(
  db: Database,
  provider: WebBillingProvider,
  products: readonly WebCatalogProduct[],
): Promise<{ products: number; prices: number }> {
  await db.transaction(async (tx) => {
    for (const product of products) {
      await tx
        .insert(webProducts)
        .values({ id: product.id, provider, name: product.name, active: product.active })
        .onConflictDoUpdate({
          target: [webProducts.id, webProducts.tenantId],
          set: { provider, name: product.name, active: product.active, importedAt: sql`now()` },
        });
      for (const price of product.prices) {
        const values = {
          id: price.id,
          productId: product.id,
          currency: price.currency,
          unitAmount: price.unitAmount,
          recurringInterval: price.interval,
          recurringIntervalCount: price.intervalCount,
          active: price.active,
        };
        await tx
          .insert(webPrices)
          .values(values)
          .onConflictDoUpdate({
            target: [webPrices.id, webPrices.tenantId],
            set: { ...values, importedAt: sql`now()` },
          });
      }
    }
    const ids = products.map((product) => product.id);
    if (ids.length > 0) {
      await tx
        .update(webProducts)
        .set({ active: false })
        .where(and(eq(webProducts.provider, provider), notInArray(webProducts.id, ids)));
    }
  });
  return {
    products: products.length,
    prices: products.reduce((sum, product) => sum + product.prices.length, 0),
  };
}

/** One provider's catalog with its prices, for the setup page. */
export async function listProviderWebCatalog(
  db: Database,
  provider: WebBillingProvider,
): Promise<WebCatalogProduct[]> {
  const [products, prices] = await Promise.all([
    db
      .select()
      .from(webProducts)
      .where(eq(webProducts.provider, provider))
      .orderBy(asc(webProducts.name)),
    db.select().from(webPrices).orderBy(asc(webPrices.unitAmount)),
  ]);
  const ids = new Set(products.map((product) => product.id));
  return products.map((product) => ({
    id: product.id,
    name: product.name,
    active: product.active,
    prices: prices
      .filter((price) => ids.has(price.productId) && price.productId === product.id)
      .map((price) => ({
        id: price.id,
        currency: price.currency,
        unitAmount: price.unitAmount,
        interval: price.recurringInterval,
        intervalCount: price.recurringIntervalCount,
        active: price.active,
      })),
  }));
}
