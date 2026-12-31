import type { Database } from "../../../db/index";
import { importWebCatalog } from "../../web/catalog";
import type { WaffoClient } from "./client";

/** Imports the store's one-time and subscription products into the shared web catalog. */
export async function importWaffoCatalog(
  db: Database,
  client: Pick<WaffoClient, "listCatalog">,
): Promise<{ products: number; prices: number }> {
  return importWebCatalog(db, "waffo", await client.listCatalog());
}
