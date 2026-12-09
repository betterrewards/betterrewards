import { and, asc, eq } from "drizzle-orm";
import type { SecretList } from "../../../crypto";
import type { Database } from "../../../db/index";
import { partners, payouts, programs, settings } from "../../../db/schema/index";
import { notFound } from "../../../services/errors";
import { payeeDetailsByUser } from "../../../services/payees";
import { paypalPayoutsCsv } from "./csv";

// The manual PayPal channel: a Payouts upload file the owner sends from their own PayPal
// account, for instances without the PayPal API connected (or for one batch by hand).

/**
 * PayPal Payouts upload file for one currency of a batch: the still-pending payouts of partners
 * who chose PayPal. Others (another method, no PayPal email in their details) are counted in
 * `skipped` so the owner pays them another way.
 */
export async function payoutBatchPaypalCsv(
  db: Database,
  input: { batchId: string; currency: string; authSecret: SecretList },
): Promise<{ csv: string; rows: number; skipped: number }> {
  const currency = input.currency.toLowerCase();
  const rows = await db
    .select({
      payoutId: payouts.id,
      userId: partners.userId,
      programName: programs.name,
      currency: payouts.currency,
      amount: payouts.amount,
    })
    .from(payouts)
    .innerJoin(partners, eq(partners.id, payouts.partnerId))
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(
      and(
        eq(payouts.batchId, input.batchId),
        eq(payouts.currency, currency),
        eq(payouts.status, "pending"),
      ),
    )
    .orderBy(asc(partners.email));
  if (rows.length === 0) throw notFound("Payout batch");
  const [config] = await db.select({ businessName: settings.businessName }).from(settings);
  const details = await payeeDetailsByUser(
    db,
    input.authSecret,
    rows.flatMap((row) => (row.userId ? [row.userId] : [])),
  );
  const paypal = rows.flatMap((row) => {
    const payee = row.userId ? details.get(row.userId) : undefined;
    if (payee?.method !== "paypal" || !payee.details) return [];
    const from = config?.businessName || row.programName;
    return [
      {
        payoutId: row.payoutId,
        payoutDetails: payee.details,
        currency: row.currency,
        amount: row.amount,
        note: `${from} partner commissions (${row.programName})`,
      },
    ];
  });
  const { csv, skipped } = paypalPayoutsCsv(currency, paypal);
  return {
    csv,
    rows: paypal.length - skipped.length,
    skipped: rows.length - paypal.length + skipped.length,
  };
}
