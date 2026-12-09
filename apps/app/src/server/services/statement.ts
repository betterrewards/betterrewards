import { formatMinorUnits } from "@betterrewards/core";
import { asc, eq } from "drizzle-orm";
import type { SecretList } from "../crypto";
import type { Database } from "../db/index";
import {
  commissionEntries,
  partners,
  payoutItems,
  payouts,
  programs,
  settings,
} from "../db/schema/index";
import { getPayeeDetails } from "./payees";

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export async function payoutStatement(db: Database, authSecret: SecretList, payoutId: string) {
  const [row] = await db
    .select({ payout: payouts, partner: partners, programName: programs.name })
    .from(payouts)
    .innerJoin(partners, eq(partners.id, payouts.partnerId))
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(eq(payouts.id, payoutId));
  if (!row) return null;
  const [[config], entries, payee] = await Promise.all([
    db.select({ businessName: settings.businessName }).from(settings),
    db
      .select({
        kind: commissionEntries.kind,
        amount: commissionEntries.amount,
        createdAt: commissionEntries.createdAt,
      })
      .from(payoutItems)
      .innerJoin(commissionEntries, eq(commissionEntries.id, payoutItems.entryId))
      .where(eq(payoutItems.payoutId, payoutId))
      .orderBy(asc(commissionEntries.createdAt)),
    row.partner.userId ? getPayeeDetails(db, authSecret, row.partner.userId) : null,
  ]);
  return {
    userId: row.partner.userId,
    payoutId: row.payout.id,
    business: config?.businessName || row.programName,
    programName: row.programName,
    partnerName: payee?.legalName || row.partner.name,
    partnerEmail: row.partner.email,
    taxId: payee?.taxId ?? null,
    currency: row.payout.currency,
    amount: row.payout.amount,
    status: row.payout.status,
    reference: row.payout.reference,
    date: row.payout.paidAt ?? row.payout.createdAt,
    entries,
  };
}

const day = (date: Date) => date.toISOString().slice(0, 10);

export function statementHtml(s: NonNullable<Awaited<ReturnType<typeof payoutStatement>>>) {
  const money = (amount: number) =>
    `${formatMinorUnits(amount, s.currency)} ${s.currency.toUpperCase()}`;
  const rows = s.entries
    .map(
      (entry) =>
        `<tr><td>${day(entry.createdAt)}</td><td>${entry.kind === "earning" ? "Commission" : "Reversal"}</td><td class="n">${escapeHtml(money(entry.amount))}</td></tr>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payout statement ${escapeHtml(s.payoutId)}</title><style>body{font:15px/1.5 system-ui,sans-serif;color:#17183b;max-width:720px;margin:40px auto;padding:0 20px}h1{font-size:24px;margin:0 0 4px}table{width:100%;border-collapse:collapse;margin:24px 0}th,td{text-align:left;padding:8px;border-bottom:1px solid #ddd}.n{text-align:right;font-variant-numeric:tabular-nums}.t{font-weight:600}dl{display:grid;grid-template-columns:140px 1fr;gap:4px 12px}dt{color:#666}dd{margin:0;overflow-wrap:anywhere}.no-print{background:#1c2bb5;color:#fff;border:0;border-radius:999px;padding:10px 20px;font:inherit;font-weight:600;cursor:pointer;margin-bottom:24px}@media print{.no-print{display:none}}</style></head><body><button class="no-print" onclick="window.print()">Print / Save as PDF</button><h1>Payout statement</h1><p>${escapeHtml(s.business)} · ${escapeHtml(s.programName)}</p><dl><dt>Paid to</dt><dd>${escapeHtml(s.partnerName)}</dd><dt>Email</dt><dd>${escapeHtml(s.partnerEmail)}</dd>${s.taxId ? `<dt>Tax ID</dt><dd>${escapeHtml(s.taxId)}</dd>` : ""}<dt>Date</dt><dd>${day(s.date)}</dd><dt>Status</dt><dd>${escapeHtml(s.status)}</dd>${s.reference ? `<dt>Reference</dt><dd>${escapeHtml(s.reference)}</dd>` : ""}<dt>Statement</dt><dd>${escapeHtml(s.payoutId)}</dd></dl><table><thead><tr><th>Date</th><th>Item</th><th class="n">Amount</th></tr></thead><tbody>${rows}<tr><td class="t" colspan="2">Total</td><td class="n t">${escapeHtml(money(s.amount))}</td></tr></tbody></table></body></html>`;
}
