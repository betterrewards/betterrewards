import { and, eq, notInArray, sql } from "drizzle-orm";
import type { Database } from "../../../db/index";
import { webPrices, webProducts } from "../../../db/schema/index";
import { recordAudit } from "../../../services/audit";
import type { PermissionReport, StripeAccount } from "./account";
import { writeStripePermissions } from "./credentials";

/** Imports Stripe Products and Prices (read) so programs can select eligible products. */
export async function importCatalog(
  db: Database,
  account: StripeAccount,
  actorUserId: string,
): Promise<{ products: number; prices: number }> {
  const catalog = await account.listWebCatalog();
  await db.transaction(async (tx) => {
    for (const product of catalog) {
      await tx
        .insert(webProducts)
        .values({
          id: product.id,
          provider: "stripe",
          name: product.name,
          active: product.active,
        })
        .onConflictDoUpdate({
          target: [webProducts.id, webProducts.tenantId],
          set: {
            provider: "stripe",
            name: product.name,
            active: product.active,
            importedAt: sql`now()`,
          },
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
    const ids = catalog.map((product) => product.id);
    if (ids.length > 0) {
      await tx
        .update(webProducts)
        .set({ active: false })
        .where(and(eq(webProducts.provider, "stripe"), notInArray(webProducts.id, ids)));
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
