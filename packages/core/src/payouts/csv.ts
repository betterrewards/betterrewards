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

function cell(value: string): string {
  const safe = FORMULA_PREFIX.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** RFC 4180 CSV (CRLF line endings, trailing newline) of a payout batch. */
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
        cell(row.programName ?? ""),
        cell(row.payoutMethod ?? ""),
        cell(row.payoutDetails ?? ""),
        cell(row.legalName ?? ""),
        cell(row.taxId ?? ""),
      ].join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

export type PaypalPayoutRow = {
  payoutId: string;
  /** Free text the partner entered as their PayPal account. */
  payoutDetails: string;
  currency: string;
  /** Minor units. */
  amount: number;
  note: string;
};

const PAYPAL_CUSTOMER_ID_MAX = 30;
const PAYPAL_NOTE_MAX = 400;
// PayPal reads amounts in these currencies with a decimal comma.
const DECIMAL_COMMA = new Set(["eur", "brl"]);
const EMAIL = /[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+/;
const PAYER_ID = /^[A-Z0-9]{13}$/;

/** The PayPal email (or PayPal payer id) in what a partner typed as their PayPal account. */
export function paypalRecipient(details: string): string | null {
  const trimmed = details.trim();
  if (PAYER_ID.test(trimmed)) return trimmed;
  return EMAIL.exec(trimmed)?.[0].toLowerCase() ?? null;
}

/**
 * A PayPal Payouts upload file (Business tools → Payouts) for one currency: no header row,
 * columns recipient, amount, currency, customer id, note, wallet. PayPal takes one currency
 * per file and limits customer ids to 30 characters without spaces, so the payout id's random
 * part is used for reconciliation.
 * https://developer.paypal.com/payouts/use-payouts/send-money/use-web-ui
 */
export function paypalPayoutsCsv(
  currency: string,
  rows: readonly PaypalPayoutRow[],
): { csv: string; skipped: string[] } {
  const code = currency.toLowerCase();
  const lines: string[] = [];
  const skipped: string[] = [];
  for (const row of rows) {
    const recipient = paypalRecipient(row.payoutDetails);
    if (row.currency.toLowerCase() !== code || !recipient || row.amount <= 0) {
      skipped.push(row.payoutId);
      continue;
    }
    const decimal = formatMinorUnits(row.amount, code);
    const amount = DECIMAL_COMMA.has(code) ? `"${decimal.replace(".", ",")}"` : decimal;
    const customerId = row.payoutId
      .replace(/^[a-z]+_/, "")
      .replaceAll(/\s/g, "")
      .slice(0, PAYPAL_CUSTOMER_ID_MAX);
    lines.push(
      [
        cell(recipient),
        amount,
        code.toUpperCase(),
        cell(customerId),
        cell(row.note.replaceAll(/[\r\n]+/g, " ").slice(0, PAYPAL_NOTE_MAX)),
        "PAYPAL",
      ].join(","),
    );
  }
  return { csv: lines.length ? `${lines.join("\r\n")}\r\n` : "", skipped };
}
