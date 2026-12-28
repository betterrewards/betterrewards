// The standard rows every import runs on, whatever they were read from: a CSV file or another
// platform's API. A source only turns what it reads into these tables. It decides nothing about
// partners or customers, and the import never learns where a row came from.

export type PartnerImportField =
  | "name"
  | "email"
  | "codes"
  | "externalId"
  | "group"
  | "commission"
  | "discountCodes";
export type CustomerImportField =
  | "customerId"
  | "partnerEmail"
  | "partnerCode"
  | "firstPaymentDate";

export type ImportRowError = {
  line: number;
  code: string;
  message: string;
  /** A value worth showing next to the reason (a group name, a bad code, another line). */
  detail?: string;
  /** What the row is about (a name, an email, a customer id), when it could be read. */
  label?: string;
  cells: string[];
};

export type ImportRow<F extends string> = {
  /** Where the row is in its source: the line, for a file. */
  line: number;
  /** The row as the source has it, in the order of the table's headers, for the error file. */
  cells: string[];
  /** Trimmed text per field; a field that is empty or not in the source is absent. */
  values: Partial<Record<F, string>>;
};

export type ImportTable<F extends string> = {
  headers: string[];
  rows: ImportRow<F>[];
  /** Rows the source could not read at all. */
  errors: ImportRowError[];
};

export type PartnerTable = ImportTable<PartnerImportField>;
export type CustomerTable = ImportTable<CustomerImportField>;

/**
 * A table from what a platform's API gave: fields a row does not have are left out, and rows
 * count from 1. The headings are the ones of the CSV format, so skipped rows can be corrected
 * and uploaded.
 */
export function importTable<F extends string>(
  columns: readonly (readonly [field: F, heading: string])[],
  items: readonly Partial<Record<F, string>>[],
): ImportTable<F> {
  return {
    headers: columns.map(([, heading]) => heading),
    rows: items.map((item, index): ImportRow<F> => {
      const values: Partial<Record<F, string>> = {};
      for (const [field] of columns) if (item[field]) values[field] = item[field];
      return { line: index + 1, cells: columns.map(([field]) => item[field] ?? ""), values };
    }),
    errors: [],
  };
}

/** A field of a platform's answer as cell text; whatever is not text is an empty cell. */
export const importText = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** Every owner's codes as one cell, when a platform lists codes and says whose each one is. */
export function importCodeCells(
  codes: readonly (readonly [owner: string | null, code: unknown])[],
): Map<string | null, string> {
  const cells = new Map<string | null, string>();
  for (const [owner, value] of codes) {
    const code = importText(value);
    if (!code) continue;
    const before = cells.get(owner);
    cells.set(owner, before ? `${before}|${code}` : code);
  }
  return cells;
}
