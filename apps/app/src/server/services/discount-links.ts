import { and, eq, inArray, sql } from "drizzle-orm";
import type { PromotionCodeIssuer } from "../billing/promotion-codes";
import type { Database } from "../db/index";
import { partners, promotionCodes } from "../db/schema/index";
import { ServiceError } from "./errors";
import type { DiscountCodeLink } from "./import";
import { recordMappedPromotionCode } from "./partners";

// Discount codes partners already share, brought along by an import: each one exists in the
// payment provider and only has to be known here as its partner's. Looking a code up is a call
// to the provider, so this runs after the import, a portion per request, and never creates or
// changes anything there. A code already linked to its partner stays linked: asking again is
// safe.

export type DiscountLinkStatus =
  | "linked"
  /** No active code with this text in the payment provider. */
  | "not_found"
  /** The code gives a discount we cannot record (a fixed amount, with some providers). */
  | "unsupported"
  /** It is already another partner's here. */
  | "taken";
export type DiscountLinkResult = DiscountCodeLink & { status: DiscountLinkStatus };

export async function linkDiscountCodes(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  input: { programId: string; links: readonly DiscountCodeLink[]; actorUserId: string },
): Promise<DiscountLinkResult[]> {
  if (!promotions) {
    throw new ServiceError(
      "promotion_codes_unavailable",
      "No connected payment provider keeps promotion codes",
    );
  }
  const { programId, links, actorUserId } = input;
  if (links.length === 0) return [];
  const members = await db
    .select({ id: partners.id })
    .from(partners)
    .where(
      and(
        eq(partners.programId, programId),
        inArray(
          partners.id,
          links.map(({ partnerId }) => partnerId),
        ),
      ),
    );
  const memberIds = new Set(members.map(({ id }) => id));
  if (links.some(({ partnerId }) => !memberIds.has(partnerId))) {
    throw new ServiceError("not_found", "A partner is not in this program", 404);
  }

  const keys = links.map(({ code }) => code.toLowerCase());
  const known = await db
    .select({ code: promotionCodes.code, partnerId: promotionCodes.partnerId })
    .from(promotionCodes)
    .where(inArray(sql`lower(${promotionCodes.code})`, keys));
  const ownerOf = new Map(known.map(({ code, partnerId }) => [code.toLowerCase(), partnerId]));
  const found = await promotions.findPromotionCodes(
    links.flatMap(({ code }) => (ownerOf.has(code.toLowerCase()) ? [] : [code])),
  );

  const results: DiscountLinkResult[] = [];
  for (const link of links) {
    const key = link.code.toLowerCase();
    const owner = ownerOf.get(key);
    const promo = found.get(key);
    let status: DiscountLinkStatus;
    if (owner) status = owner === link.partnerId ? "linked" : "taken";
    else if (!promo) status = "not_found";
    else if (!promo.couponId) status = "unsupported";
    else {
      const { couponId } = promo;
      const linked = await db.transaction((tx) =>
        recordMappedPromotionCode(tx, {
          partnerId: link.partnerId,
          programId,
          promo: { ...promo, couponId },
          actorUserId,
        }),
      );
      status = linked ? "linked" : "taken";
      if (linked) ownerOf.set(key, link.partnerId);
    }
    results.push({ ...link, status });
  }
  return results;
}
