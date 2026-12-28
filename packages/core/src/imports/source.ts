import type { CustomerTable, PartnerTable } from "./rows";

/** What another platform holds, as standard rows. */
export type ImportSourceData = {
  partners: PartnerTable;
  customers: CustomerTable;
  /**
   * How many the platform has that are not rows because there is nothing to bring over: partners
   * it never approved, visitors who never became customers. A row with a problem is not one of
   * these; it goes in the tables and is reported.
   */
  leftOut: { partners: number; customers: number };
  /** The query parameters of the links partners already share (`ref` in `?ref=ada`). */
  linkParams: string[];
};

export type ImportSourceAccess = {
  /** The key the owner enters for this one import. It is never stored or logged. */
  apiKey: string;
  fetch: typeof fetch;
};

/**
 * Another affiliate platform partners and customers can be imported from. Each one is a package
 * in `plugins/imports/<platform>` that implements this, listed once in the app's
 * `services/import-sources.ts`.
 */
export type ImportSource = {
  id: string;
  /** The platform's own name, as the page shows it. */
  name: string;
  /**
   * Where the owner gets the key, and what it has to be allowed to do. Empty when the platform's
   * keys cannot be limited: the page then says that the key gives full access.
   */
  apiKey: { url: string; permissions: readonly string[] };
  /** Reads everything. Fails with an {@link ImportSourceError}, never with half of the data. */
  read(access: ImportSourceAccess): Promise<ImportSourceData>;
};

export type ImportSourceErrorCode =
  | "invalid_key"
  | "missing_permission"
  | "rate_limited"
  | "several_programs"
  | "too_large"
  | "unavailable";

/** Why a platform could not be read. The message is shown to the owner; it never holds the key. */
export class ImportSourceError extends Error {
  constructor(
    readonly code: ImportSourceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ImportSourceError";
  }
}
