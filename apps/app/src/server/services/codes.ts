import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/index";
import { partners, promotionCodes, referralCodes } from "../db/schema/index";
import type { PromotionCodeIssuer } from "../billing/promotion-codes";

// A partner may choose their code when applying. It becomes both the `?via=` referral code
// (lowercase) and, for programs with a discount, the Stripe promotion code (uppercase). Stripe
// allows only letters and digits in a promotion code, so that is the rule here too.

export const customCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9]{3,30}$/, "Use 3 to 30 letters and digits");

/** Free across referral codes, promotion codes, other applicants and the Stripe account. */
export async function isCodeAvailable(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  rawCode: string,
): Promise<boolean> {
  const code = rawCode.trim().toLowerCase();
  const [referral, promo, requested] = await Promise.all([
    db.$count(referralCodes, sql`${referralCodes.code} = ${code}`),
    db.$count(promotionCodes, sql`lower(${promotionCodes.code}) = ${code}`),
    db.$count(partners, sql`lower(${partners.requestedCode}) = ${code}`),
  ]);
  if (referral > 0 || promo > 0 || requested > 0) return false;
  if (!promotions) return true;
  try {
    return !(await promotions.isPromotionCodeTaken(code.toUpperCase()));
  } catch (error) {
    // Promotion code access is optional, so a key without it must not block applications.
    console.warn("[codes] could not check the code in Stripe", error);
    return true;
  }
}
