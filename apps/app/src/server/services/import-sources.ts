import {
  ImportSourceError,
  type ImportSource,
  type ImportSourceAccess,
  type ImportSourceData,
} from "@betterrewards/core";
import { affonso } from "@betterrewards/import-affonso";
import { rewardful } from "@betterrewards/import-rewardful";
import { tolt } from "@betterrewards/import-tolt";
import { notFound, ServiceError } from "./errors";

/**
 * Every platform an import can read from directly; the import page offers what is listed here.
 * A new one is a package in `plugins/imports/<platform>` and one entry in this list.
 */
export const IMPORT_SOURCES: readonly ImportSource[] = [affonso, rewardful, tolt];

/** More than for a file, which can be split: what a platform holds comes in one piece. */
export const IMPORT_SOURCE_MAX_ROWS = 10_000;

/** Reads a platform with the owner's key, which goes nowhere but into its own requests. */
export async function readImportSource(
  id: string,
  access: ImportSourceAccess,
  sources = IMPORT_SOURCES,
): Promise<ImportSourceData> {
  const source = sources.find((known) => known.id === id);
  if (!source) throw notFound("Platform");
  try {
    return await source.read(access);
  } catch (error) {
    if (!(error instanceof ImportSourceError)) throw error;
    throw new ServiceError(`import_${error.code}`, error.message, 400);
  }
}
