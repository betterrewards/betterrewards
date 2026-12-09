import { formatMinorUnits } from "../shared/currency";

export type PayoutCsvRow = {
  payoutId: string;
  partnerId: string;
  partnerExternalId: string | null;
  partnerName: string;
  partnerEmail: string;
  currency: string;
  /** Minor units. */
  amount: number;
  /** The program the payout is for (a partner can be in several). */
  programName?: string;
  /** How the partner asked to be paid, as entered in the portal. */
  payoutMethod?: string | null;
  payoutDetails?: string | null;
  legalName?: string | null;
  taxId?: string | null;
};

const HEADER = [
  "payout_id",
  "partner_id",
  "partner_external_id",
  "partner_name",
  "partner_email",
  "currency",
  "amount",
  "amount_minor",
  "program",
  "payout_method",
  "payout_details",
  "legal_name",
  "tax_id",
];

/**
 * Spreadsheet apps execute cells starting with these characters as formulas (CSV injection).
 * Such values are prefixed with a single quote so they are shown as text.
 */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/** Formula-injection-safe RFC 4180 CSV cell formatter. */
export function csvCell(value: string): string {
  const safe = FORMULA_PREFIX.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** RFC 4180 CSV (CRLF line endings, trailing newline) of a payout batch. */
export function payoutsToCsv(rows: readonly PayoutCsvRow[]): string {
  const lines = [HEADER.join(",")];
  for (const row of rows) {
    lines.push(
      [
        csvCell(row.payoutId),
        csvCell(row.partnerId),
        csvCell(row.partnerExternalId ?? ""),
        csvCell(row.partnerName),
        csvCell(row.partnerEmail),
        csvCell(row.currency.toUpperCase()),
        formatMinorUnits(row.amount, row.currency),
        String(row.amount),
        csvCell(row.programName ?? ""),
        csvCell(row.payoutMethod ?? ""),
        csvCell(row.payoutDetails ?? ""),
        csvCell(row.legalName ?? ""),
        csvCell(row.taxId ?? ""),
      ].join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}
