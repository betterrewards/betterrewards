import { parseCsv } from "@betterrewards/core";
import {
  CUSTOMER_COLUMNS,
  hasRequiredColumns,
  PARTNER_COLUMNS,
  type CustomerImportField,
  type ImportColumn,
  type PartnerImportField,
} from "../../lib/import-format";
import { ServiceError } from "./errors";

// The rows every import runs on, whatever they were read from. A source (the CSV reader here;
// another platform's API would be one more) only turns what it reads into these tables: it
// decides nothing about partners or customers, and the plan never learns where a row came from.

export const IMPORT_MAX_ROWS = 2000;
export const IMPORT_MAX_BYTES = 1_000_000;

export type ImportRowError = {
  line: number;
  code: string;
  message: string;
  /** A value worth showing next to the reason (a group name, a bad code, another line). */
  detail?: string;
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

/** An uploaded file and which heading holds each field. */
export type ImportCsvFile = { csvText: string; mapping: Record<string, string | null> };

function readCsv<F extends string>(
  file: ImportCsvFile,
  label: string,
  columns: readonly ImportColumn<F>[],
): ImportTable<F> {
  if (new TextEncoder().encode(file.csvText).length > IMPORT_MAX_BYTES) {
    throw new ServiceError("file_too_large", `The ${label} file is bigger than 1 MB`, 400);
  }
  // Bytes that were not UTF-8 (Excel's older CSV formats) arrive as U+FFFD: names would be lost.
  if (file.csvText.includes("\uFFFD")) {
    throw new ServiceError(
      "invalid_encoding",
      `The ${label} file is not UTF-8. In Excel, save it as "CSV UTF-8" and try again.`,
      400,
    );
  }
  const parsed = parseCsv(file.csvText);
  if (parsed.headers.length === 0) {
    throw new ServiceError("empty_file", `The ${label} file has no header row`, 400);
  }
  const lowered = parsed.headers.map((header) => header.toLowerCase());
  if (new Set(lowered).size !== lowered.length) {
    throw new ServiceError(
      "duplicate_headers",
      `Two columns of the ${label} file have the same heading`,
      400,
    );
  }

  const indexOf = new Map<F, number>();
  for (const [name, header] of Object.entries(file.mapping)) {
    const column = columns.find(({ field }) => field === name);
    if (!column) {
      throw new ServiceError(
        "invalid_mapping",
        `"${name}" is not a field of the ${label} file`,
        400,
      );
    }
    if (!header) continue;
    const index = parsed.headers.indexOf(header);
    if (index < 0) {
      throw new ServiceError("invalid_mapping", `A mapped column is not in the ${label} file`, 400);
    }
    if ([...indexOf.values()].includes(index)) {
      throw new ServiceError(
        "invalid_mapping",
        `One column of the ${label} file is mapped twice`,
        400,
      );
    }
    indexOf.set(column.field, index);
  }

  const valuesOf = (cells: readonly string[]) => {
    const values: Partial<Record<F, string>> = {};
    for (const [field, index] of indexOf) {
      const value = (cells[index] ?? "").trim();
      if (value) values[field] = value;
    }
    return values;
  };
  return {
    headers: parsed.headers,
    rows: parsed.rows.map((row) => ({ ...row, values: valuesOf(row.cells) })),
    errors: parsed.errors.map((error) => ({ ...error, code: "wrong_columns" })),
  };
}

export function readPartnersCsv(file: ImportCsvFile): PartnerTable {
  if (!hasRequiredColumns("partners", mapped(file))) {
    throw new ServiceError("invalid_mapping", "Map an email column of the partners file", 400);
  }
  return readCsv(file, "partners", PARTNER_COLUMNS);
}

export function readCustomersCsv(file: ImportCsvFile): CustomerTable {
  if (!hasRequiredColumns("customers", mapped(file))) {
    throw new ServiceError(
      "invalid_mapping",
      "Map the customer id column of the customers file, and the partner's email or code",
      400,
    );
  }
  return readCsv(file, "customers", CUSTOMER_COLUMNS);
}

const mapped = (file: ImportCsvFile): Record<string, string> =>
  Object.fromEntries(Object.entries(file.mapping).map(([field, header]) => [field, header ?? ""]));
