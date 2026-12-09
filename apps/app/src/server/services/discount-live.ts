import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../db/index";
import { programStoreOffers } from "../db/schema/index";

/**
 * A program's customer discount is only promised to partners and their audience once something
 * can actually give it: a Stripe coupon, a store offer the instance created (App Store / Google
 * Play), or an offer id the owner entered for their own paywall. Until then join pages, the
 * directory, emails and the network listing show no discount, so nobody is promised one that
 * checkout does not honour.
 */
type DiscountProgram = {
  id: string;
  discountBps: number | null;
  stripeCouponId: string | null;
  appleOfferId: string | null;
  googlePlayOfferId: string | null;
};

const hasOwnSource = (program: DiscountProgram) =>
  Boolean(program.stripeCouponId || program.appleOfferId || program.googlePlayOfferId);

/** Ids of the programs whose discount can be given today. */
export async function liveDiscountProgramIds(
  db: Database,
  rows: readonly DiscountProgram[],
): Promise<Set<string>> {
  const withDiscount = rows.filter((program) => (program.discountBps ?? 0) > 0);
  const live = new Set(withDiscount.filter(hasOwnSource).map((program) => program.id));
  const rest = withDiscount.filter((program) => !live.has(program.id)).map((program) => program.id);
  if (rest.length > 0) {
    const offers = await db
      .selectDistinct({ programId: programStoreOffers.programId })
      .from(programStoreOffers)
      .where(
        and(inArray(programStoreOffers.programId, rest), eq(programStoreOffers.status, "active")),
      );
    for (const offer of offers) live.add(offer.programId);
  }
  return live;
}

export async function programDiscountLive(db: Database, program: DiscountProgram) {
  return (await liveDiscountProgramIds(db, [program])).has(program.id);
}

/** The program's discount as partners should see it: null while nothing can give it. */
export const shownDiscountBps = (program: DiscountProgram, live: ReadonlySet<string>) =>
  live.has(program.id) && (program.discountBps ?? 0) > 0 ? program.discountBps : null;
