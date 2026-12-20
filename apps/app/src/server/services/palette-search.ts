import { asc, eq, sql } from "drizzle-orm";
import type { Database } from "../db/index";
import { partners, programs } from "../db/schema/index";
import { ServiceError } from "./errors";

// What the ⌘K palette searches: this instance's partners and programs, by name (partners also by
// email for the owner typing an address). Staff only; the handler checks the session too, and this
// service owns the rule so it can be tested without a request.

export const PALETTE_SEARCH_LIMIT = 8;

/** Role the current request's session user has (see `SessionUser`); anything else is not staff. */
export type PaletteViewer = { role: string } | null;

const likePattern = (query: string) =>
  `%${query
    .trim()
    .toLowerCase()
    .replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;

export async function searchPalette(db: Database, query: string, limit = PALETTE_SEARCH_LIMIT) {
  const q = query.trim();
  if (!q) return { partners: [], programs: [] };
  const pattern = likePattern(q);
  const [partnerRows, programRows] = await Promise.all([
    db
      .select({
        id: partners.id,
        name: partners.name,
        email: partners.email,
        programName: programs.name,
      })
      .from(partners)
      .innerJoin(programs, eq(programs.id, partners.programId))
      .where(
        sql`lower(${partners.name}) like ${pattern} escape '\\' or lower(${partners.email}) like ${pattern} escape '\\'`,
      )
      .orderBy(asc(partners.name))
      .limit(limit),
    db
      .select({ id: programs.id, name: programs.name, slug: programs.slug })
      .from(programs)
      .where(sql`lower(${programs.name}) like ${pattern} escape '\\'`)
      .orderBy(asc(programs.name))
      .limit(limit),
  ]);
  return { partners: partnerRows, programs: programRows };
}

/** Staff-only palette search: the owner and admins of this instance, nobody else. */
export async function searchPaletteForViewer(db: Database, viewer: PaletteViewer, query: string) {
  if (!viewer) throw new ServiceError("unauthorized", "Sign in required", 401);
  if (viewer.role !== "owner" && viewer.role !== "admin") {
    throw new ServiceError("forbidden", "Admins only", 403);
  }
  return searchPalette(db, query);
}
