import { createId } from "@betterrewards/core";
import { and, eq, notInArray, sql } from "drizzle-orm";
import {
  errorMessage,
  type ImportedProduct,
  perStoreProvider,
  STORE_PROVIDERS,
  type StoreApis,
  type StoreProvider,
} from "../billing/store";
import type { Database } from "../db/index";
import { storeProducts } from "../db/schema/index";
import { recordAudit } from "./audit";

export type { StoreProvider };

export type StoreCatalogImport = {
  /** Products imported per store; null where the store is not connected. */
  imported: Record<StoreProvider, number | null>;
  /** Stores whose API refused (wrong key, missing permission…); their catalog is left as it was. */
  errors: { provider: StoreProvider; message: string }[];
};

async function saveProducts(db: Database, provider: StoreProvider, products: ImportedProduct[]) {
  await db.transaction(async (tx) => {
    const ids: string[] = [];
    for (const product of products) {
      const values = { ...product, importedAt: new Date() };
      const [row] = await tx
        .insert(storeProducts)
        .values({ id: createId("spr"), provider, ...values })
        .onConflictDoUpdate({
          target: [
            storeProducts.provider,
            storeProducts.productId,
            storeProducts.basePlanId,
            storeProducts.tenantId,
          ],
          set: values,
        })
        .returning({ id: storeProducts.id });
      if (row) ids.push(row.id);
    }
    // Products the store no longer lists stay (programs may point at them) but are inactive.
    await tx
      .update(storeProducts)
      .set({ active: false })
      .where(
        and(
          eq(storeProducts.provider, provider),
          ids.length > 0 ? notInArray(storeProducts.id, ids) : sql`true`,
        ),
      );
  });
}

/** Imports the subscription catalogs of the connected stores (each store reads its own). */
export async function importStoreCatalog(
  db: Database,
  apis: StoreApis,
  actorUserId: string | null,
): Promise<StoreCatalogImport> {
  const result: StoreCatalogImport = {
    imported: perStoreProvider((): number | null => null),
    errors: [],
  };
  for (const provider of STORE_PROVIDERS) {
    const api = apis[provider];
    if (!api) continue;
    try {
      const products = await api.listProducts();
      await saveProducts(db, provider, products);
      result.imported[provider] = products.length;
    } catch (error) {
      result.errors.push({ provider, message: errorMessage(error) });
    }
  }
  if (STORE_PROVIDERS.some((provider) => result.imported[provider] !== null)) {
    await recordAudit(db, {
      type: "store.catalog_imported",
      actorUserId,
      data: { imported: result.imported, failed: result.errors.map((error) => error.provider) },
    });
  }
  return result;
}

export async function listStoreProducts(db: Database) {
  return db
    .select()
    .from(storeProducts)
    .orderBy(
      storeProducts.provider,
      storeProducts.groupName,
      storeProducts.name,
      storeProducts.basePlanId,
    );
}
