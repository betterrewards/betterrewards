import { csvCell } from "../payouts/csv";

// A small CSV reader for the partner/customer import (and its browser preview, which only
// needs the headers and a guessed column mapping). The server re-parses the raw text before
// anything is trusted, so this one parser serves both sides. Deliberately lenient about
// quotes in the middle of a field, strict about each row's column count.

export type CsvRow = { line: number; cells: string[] };
/** A row that could not be read as columns, with its cells as sent (for the error file). */
export type CsvParseError = { line: number; message: string; cells: string[] };
export type ParsedCsv = {
  headers: string[];
  separator: "," | ";" | "\t";
  rows: CsvRow[];
  errors: CsvParseError[];
};

const SEPARATORS = [",", ";", "\t"] as const;

/** The separator the header line itself uses (outside quotes); a comma when it is ambiguous. */
function detectSeparator(text: string): (typeof SEPARATORS)[number] {
  let inQuotes = false;
  const counts: Record<string, number> = { ",": 0, ";": 0, "\t": 0 };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') i++;
      else inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (ch === "\n" || ch === "\r") break;
    if (ch === "," || ch === ";" || ch === "\t") counts[ch] = (counts[ch] ?? 0) + 1;
  }
  let best: (typeof SEPARATORS)[number] = ",";
  for (const sep of SEPARATORS) {
    if ((counts[sep] ?? 0) > (counts[best] ?? 0)) best = sep;
  }
  return best;
}

type RawRow = { line: number; cells: string[]; unterminated: boolean };

const isBlankRow = (row: RawRow) => row.cells.length === 1 && (row.cells[0] ?? "").trim() === "";

function splitRows(text: string, separator: string): RawRow[] {
  const rows: RawRow[] = [];
  let cells: string[] = [];
  let field = "";
  let inQuotes = false;
  let afterQuote = false;
  let line = 1;
  let rowLine = 1;
  let fieldStarted = false;

  const endField = () => {
    cells.push(field);
    field = "";
    fieldStarted = false;
    afterQuote = false;
  };
  const endRow = (unterminated = false) => {
    endField();
    rows.push({ line: rowLine, cells, unterminated });
    cells = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
          afterQuote = true;
        }
        continue;
      }
      if (ch === "\n") line++;
      field += ch;
      continue;
    }
    if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      endRow();
      line++;
      rowLine = line;
      continue;
    }
    if (ch === "\n") {
      endRow();
      line++;
      rowLine = line;
      continue;
    }
    if (ch === separator) {
      endField();
      continue;
    }
    if (ch === '"' && !fieldStarted && field === "" && !afterQuote) {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }
    field += ch;
    fieldStarted = true;
  }
  if (inQuotes) {
    endRow(true);
  } else if (field !== "" || cells.length > 0 || fieldStarted) {
    endRow();
  }
  return rows;
}

/**
 * Parses CSV text: a byte order mark is dropped, the separator is detected from the header
 * (comma, semicolon or tab), blank lines are skipped, and rows whose column count differs
 * from the header's are reported by their real (1-based, counting lines inside quotes) line.
 */
export function parseCsv(input: string): ParsedCsv {
  const text = input.startsWith("﻿") ? input.slice(1) : input;
  const separator = detectSeparator(text);
  const raw = splitRows(text, separator);
  const content = raw.filter((row) => !isBlankRow(row));
  const [first, ...rest] = content;
  if (!first) return { headers: [], separator, rows: [], errors: [] };
  const headers = first.cells.map((cell) => cell.trim());
  const rows: CsvRow[] = [];
  const errors: CsvParseError[] = [];
  if (first.unterminated) {
    errors.push({ line: first.line, message: "Unterminated quoted cell", cells: first.cells });
  }
  for (const row of rest) {
    if (row.unterminated) {
      errors.push({ line: row.line, message: "Unterminated quoted cell", cells: row.cells });
    } else if (row.cells.length !== headers.length) {
      errors.push({
        line: row.line,
        message: `Expected ${headers.length} columns, found ${row.cells.length}`,
        cells: row.cells,
      });
    } else {
      rows.push({ line: row.line, cells: row.cells });
    }
  }
  return { headers, separator, rows, errors };
}

const normalizeHeader = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/** The index of the first header matching any alias (word-for-word first, then containing). */
export function guessColumnIndex(headers: readonly string[], aliases: readonly string[]): number {
  const wanted = aliases.map(normalizeHeader).filter(Boolean);
  const normalized = headers.map(normalizeHeader);
  for (const alias of wanted) {
    const exact = normalized.indexOf(alias);
    if (exact >= 0) return exact;
  }
  return normalized.findIndex(
    (header) =>
      header !== "" && wanted.some((alias) => header.includes(alias) || alias.includes(header)),
  );
}

/** One row of the import error file: the source line, what is wrong, and the row as sent. */
export type ImportErrorRow = { line: number; message: string; cells: readonly string[] };

/** The downloadable error file: each bad row with its reason, cells formula-injection-safe. */
export function importErrorsToCsv(
  headers: readonly string[],
  errors: readonly ImportErrorRow[],
): string {
  const lines = [["line", "error", ...headers].map(csvCell).join(",")];
  for (const error of errors) {
    lines.push(
      [String(error.line), error.message, ...Array.from(error.cells)]
        .map((cell) => csvCell(cell))
        .join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}
