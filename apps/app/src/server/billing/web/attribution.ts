import { CLICK_METADATA_KEY, parseClickId } from "@betterrewards/core";
import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../../db/index";
import { promotionCodes } from "../../db/schema/index";

/** The click id a web checkout carries in its metadata/custom data, if ours. */
export function clickIdFromMetadata(metadata: unknown): string | null {
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) return null;
  return parseClickId(Reflect.get(metadata, CLICK_METADATA_KEY));
}

/**
 * The partner behind one of these provider promotion/discount ids, from an **active**
 * `promotion_codes` row. Codes beat clicks: the canonical pipeline passes the partner to
 * `decideAttribution`, which chooses it over a click when both are present.
 */
export async function promotionCodePartner(
  db: Database,
  externalIds: readonly string[],
): Promise<string | null> {
  const ids = [...new Set(externalIds.map((id) => id.trim()).filter((id) => id.length > 0))];
  if (ids.length === 0) return null;
  const rows = await db
    .select({ externalId: promotionCodes.externalId, partnerId: promotionCodes.partnerId })
    .from(promotionCodes)
    .where(and(inArray(promotionCodes.externalId, ids), eq(promotionCodes.active, true)));
  if (rows.length === 0) return null;
  for (const id of ids) {
    const row = rows.find((candidate) => candidate.externalId === id);
    if (row) return row.partnerId;
  }
  return null;
}
