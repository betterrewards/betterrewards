import { expect } from "vitest";
import type { PromotionCodeIssuer } from "../../apps/app/src/server/billing/promotion-codes";

// What an import relies on to link the discount codes partners already share: a real provider
// finds a code by its text in any case, not by part of it, and answers "no such code" (never an
// error, which would hold up every code asked for with it) for whatever a file may contain.

const NOT_CODES = [
  "SUMMER-20",
  "ada_10",
  "20%OFF",
  "ada.k",
  "a/b?c=1",
  "折扣10",
  "A",
  "X".repeat(128),
];

/** Makes one uniquely named code, looks it up, turns it off and has `remove` delete it. */
export async function checkCodeLookup(
  issuer: PromotionCodeIssuer,
  remove: (made: { id: string; couponId: string }) => Promise<unknown>,
): Promise<void> {
  const code = `BR${Date.now().toString(36)}`.toUpperCase();
  const couponId = await issuer.createCoupon({
    name: "betterrewards lookup check",
    percentOff: 10,
    duration: "once",
    durationInMonths: null,
    appliesToProducts: [],
  });
  const made = await issuer.createPromotionCode({
    couponId,
    code,
    metadata: { source: "betterrewards-sandbox-test" },
  });
  try {
    for (const text of [code, code.toLowerCase()]) {
      const found = await issuer.findPromotionCodes([text, code.slice(0, 6), ...NOT_CODES]);
      expect([...found.keys()]).toEqual([code.toLowerCase()]);
      expect(found.get(code.toLowerCase())).toMatchObject({ id: made.id, code });
      expect(found.get(code.toLowerCase())?.couponId).toBeTruthy();
    }
    await issuer.setPromotionCodeActive(made.id, false);
    expect((await issuer.findPromotionCodes([code])).size).toBe(0);
  } finally {
    await remove({ id: made.id, couponId });
  }
}
