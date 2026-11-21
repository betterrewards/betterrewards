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
];

/**
 * Spreadsheet apps execute cells starting with these characters as formulas (CSV injection).
 * Such values are prefixed with a single quote so they are shown as text.
 */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

function cell(value: string): string {
  const safe = FORMULA_PREFIX.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** RFC 4180 CSV (CRLF line endings, trailing newline) for the manual payout adapter. */
export function payoutsToCsv(rows: readonly PayoutCsvRow[]): string {
  const lines = [HEADER.join(",")];
  for (const row of rows) {
    lines.push(
      [
        cell(row.payoutId),
        cell(row.partnerId),
        cell(row.partnerExternalId ?? ""),
        cell(row.partnerName),
        cell(row.partnerEmail),
        cell(row.currency.toUpperCase()),
        formatMinorUnits(row.amount, row.currency),
        String(row.amount),
      ].join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}
