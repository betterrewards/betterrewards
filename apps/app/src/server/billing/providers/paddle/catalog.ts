import { paddleAmountToMinor } from "@betterrewards/paddle";
import type { Database } from "../../../db/index";
import { importWebCatalog, type WebCatalogProduct } from "../../web/catalog";
import type { PaddleClient, PaddleProduct } from "./client";

/** Converts Paddle products with included prices to the shared web catalog shape. */
export function paddleCatalog(products: readonly PaddleProduct[]): WebCatalogProduct[] {
  return products.map((product) => ({
    id: product.id,
    name: product.name,
    active: product.status === undefined ? true : product.status === "active",
    prices: (product.prices ?? []).map((price) => ({
      id: price.id,
      currency: (price.unit_price?.currency_code ?? "USD").toLowerCase(),
      unitAmount: paddleAmountToMinor(price.unit_price?.amount),
      interval: price.billing_cycle?.interval ?? null,
      intervalCount: price.billing_cycle?.frequency ?? null,
      active: price.status === undefined ? true : price.status === "active",
    })),
  }));
}

/** Imports Paddle's products and prices into the shared catalog, leaving other providers alone. */
export async function importPaddleCatalog(
  db: Database,
  client: PaddleClient,
): Promise<{ products: number; prices: number }> {
  const products = await client.listProducts();
  return importWebCatalog(db, "paddle", paddleCatalog(products));
}
