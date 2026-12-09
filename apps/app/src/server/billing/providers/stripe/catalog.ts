import { notInArray, sql } from "drizzle-orm";
import type { Database } from "../../../db/index";
import { stripePrices, stripeProducts } from "../../../db/schema/index";
import { recordAudit } from "../../../services/audit";
import type { PermissionReport, StripeAccount } from "./account";
import { writeStripePermissions } from "./credentials";

/** Imports Stripe Products and Prices (read) so programs can select eligible products. */
export async function importCatalog(
  db: Database,
  account: StripeAccount,
  actorUserId: string,
): Promise<{ products: number; prices: number }> {
  const catalog = await account.listCatalog();
  await db.transaction(async (tx) => {
    for (const product of catalog) {
      await tx
        .insert(stripeProducts)
        .values({ id: product.id, name: product.name, active: product.active })
        .onConflictDoUpdate({
          target: stripeProducts.id,
          set: { name: product.name, active: product.active, importedAt: sql`now()` },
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
          .insert(stripePrices)
          .values(values)
          .onConflictDoUpdate({
            target: stripePrices.id,
            set: { ...values, importedAt: sql`now()` },
          });
      }
    }
    const ids = catalog.map((product) => product.id);
    if (ids.length > 0) {
      await tx
        .update(stripeProducts)
        .set({ active: false })
        .where(notInArray(stripeProducts.id, ids));
    }
    await recordAudit(tx, {
      type: "stripe.catalog_imported",
      actorUserId,
      data: { products: catalog.length },
    });
  });
  return {
    products: catalog.length,
    prices: catalog.reduce((sum, product) => sum + product.prices.length, 0),
  };
}

export async function checkStripe(db: Database, account: StripeAccount) {
  const report = await account.checkPermissions();
  await savePermissionReport(db, report);
  return report;
}

/** Stores a permission probe. `webhookVerified` overrides the probe (an endpoint just made). */
export async function savePermissionReport(
  db: Database,
  report: PermissionReport,
  overrides: { webhookVerified?: boolean } = {},
) {
  await writeStripePermissions(
    db,
    {
      ...report.permissions,
      keyValid: report.keyValid,
      webhookVerified:
        overrides.webhookVerified ??
        (report.webhook?.found === true && report.webhook.missingEvents.length === 0),
    },
    new Date(),
  );
}
