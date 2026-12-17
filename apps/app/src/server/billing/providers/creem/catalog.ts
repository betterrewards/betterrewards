import type { Database } from "../../../db/index";
import { importWebCatalog, type WebCatalogProduct } from "../../web/catalog";
import type { CreemClient } from "./client";

/** Imports Creem products and price versions into the shared web catalog for this provider. */
export async function importCreemCatalog(
  db: Database,
  client: Pick<CreemClient, "listCatalog">,
  products?: readonly WebCatalogProduct[],
): Promise<{ products: number; prices: number }> {
  const catalog = products ? [...products] : await client.listCatalog();
  return importWebCatalog(db, "creem", catalog);
}
