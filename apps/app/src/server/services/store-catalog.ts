import { createId, parseMajorUnits, currencyExponent } from "@betterrewards/core";
import { googlePlayMoneyToMinor } from "@betterrewards/google-play";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { appleSubscriptionPeriod } from "../../lib/referral-discount";
import type { StoreClients } from "../billing/store-clients";
import type { Database } from "../db/index";
import { storeProducts } from "../db/schema/index";
import { recordAudit } from "./audit";

export type StoreProvider = "apple_iap" | "google_play";

type ImportedProduct = {
  productId: string;
  basePlanId: string;
  name: string;
  groupName: string | null;
  billingPeriod: string | null;
  referencePriceMinor: number | null;
  referenceCurrency: string | null;
  externalRef: string | null;
  active: boolean;
};

export type StoreCatalogImport = {
  /** Products imported per store; null where the store is not connected. */
  imported: Record<StoreProvider, number | null>;
  /** Stores whose API refused (wrong key, missing permission…); their catalog is left as it was. */
  errors: { provider: StoreProvider; message: string }[];
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** "19.99" USD → 1999, even when the store gives more decimals than the currency has. */
function toMinor(price: string, currency: string): number | null {
  const exact = parseMajorUnits(price, currency);
  if (exact !== null) return exact;
  const value = Number(price);
  return Number.isFinite(value) ? Math.round(value * 10 ** currencyExponent(currency)) : null;
}

const REMOVED_STATES = new Set(["DEVELOPER_REMOVED_FROM_SALE", "REMOVED_FROM_SALE"]);

async function appleProducts(
  apple: NonNullable<StoreClients["apple"]>,
): Promise<ImportedProduct[]> {
  const appId = await apple.client.findAppId(apple.bundleId);
  if (!appId) {
    throw new Error(
      `No app with bundle id ${apple.bundleId} is visible to this App Store Connect key`,
    );
  }
  const subscriptions = await apple.client.listSubscriptions(appId);
  const out: ImportedProduct[] = [];
  for (const sub of subscriptions) {
    const prices = await apple.client.listCurrentPrices(sub.id);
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
}

async function googleProducts(
  google: NonNullable<StoreClients["google"]>,
): Promise<ImportedProduct[]> {
  const subscriptions = await google.listSubscriptions();
  return subscriptions.flatMap((sub) =>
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
}

async function saveProducts(db: Database, provider: StoreProvider, products: ImportedProduct[]) {
  await db.transaction(async (tx) => {
    const ids: string[] = [];
    for (const product of products) {
      const values = { ...product, importedAt: new Date() };
      const [row] = await tx
        .insert(storeProducts)
        .values({ id: createId("spr"), provider, ...values })
        .onConflictDoUpdate({
          target: [storeProducts.provider, storeProducts.productId, storeProducts.basePlanId],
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

/** Imports the App Store and Google Play subscription catalogs (whichever are connected). */
export async function importStoreCatalog(
  db: Database,
  clients: Partial<StoreClients>,
  actorUserId: string | null,
): Promise<StoreCatalogImport> {
  const result: StoreCatalogImport = {
    imported: { apple_iap: null, google_play: null },
    errors: [],
  };
  const { apple, google } = clients;
  const sources: [StoreProvider, (() => Promise<ImportedProduct[]>) | null][] = [
    ["apple_iap", apple ? () => appleProducts(apple) : null],
    ["google_play", google ? () => googleProducts(google) : null],
  ];
  for (const [provider, load] of sources) {
    if (!load) continue;
    try {
      const products = await load();
      await saveProducts(db, provider, products);
      result.imported[provider] = products.length;
    } catch (error) {
      result.errors.push({ provider, message: errorMessage(error) });
    }
  }
  if (result.imported.apple_iap !== null || result.imported.google_play !== null) {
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
