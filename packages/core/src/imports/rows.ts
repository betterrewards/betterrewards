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
