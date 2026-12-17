import type { Database } from "../../../db/index";
import { recordAudit } from "../../../services/audit";
import { importWebCatalog } from "../../web/catalog";
import type { DodoClient } from "./client";

/**
 * Imports Dodo Payments products and prices into the shared web catalog (`provider = 'dodo'`),
 * deactivating only Dodo products that disappeared. Docs:
 * https://docs.dodopayments.com/api-reference/products/get-products
 */
export async function importDodoCatalog(
  db: Database,
  client: DodoClient,
  actorUserId?: string,
): Promise<{ products: number; prices: number }> {
  const catalog = await client.listCatalog();
  const result = await importWebCatalog(db, "dodo", catalog);
  if (actorUserId) {
    await recordAudit(db, {
      type: "dodo.catalog_imported",
      actorUserId,
      subjectType: "billing_provider",
      subjectId: "dodo",
      data: result,
    });
  }
  return result;
}
