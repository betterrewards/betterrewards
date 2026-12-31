import { ServiceError } from "../../../services/errors";
import type { PromotionCodeIssuer } from "../../promotion-codes";
import type { WaffoClient, WaffoProduct } from "./client";

const MAX_COUPON_NAME = 64;

/** Billing periods per year. */
const PERIODS_PER_YEAR: Record<string, number> = {
  weekly: 52,
  monthly: 12,
  quarterly: 4,
  yearly: 1,
};

/**
 * A program's discount runs for months, a Waffo coupon for billing periods. Counted in the
 * shortest period among the products it covers, so a yearly plan alone gets one period for 12
 * months, and a customer on a mix of plans never gets less than promised.
 */
export function couponPeriods(
  months: number,
  products: readonly Pick<WaffoProduct, "id" | "billingPeriod">[],
  appliesToProducts: readonly string[],
): number {
  const covered = products.filter(
    ({ id }) => appliesToProducts.length === 0 || appliesToProducts.includes(id),
  );
  const perYear = covered.flatMap(({ billingPeriod }) => {
    const periods = billingPeriod ? PERIODS_PER_YEAR[billingPeriod] : undefined;
    return periods ? [periods] : [];
  });
  return Math.max(1, Math.ceil((months * (perYear.length > 0 ? Math.max(...perYear) : 12)) / 12));
}

/** Waffo keeps a coupon with one promotion code per partner, like Stripe. */
export function createWaffoPromotionCodes(client: WaffoClient): PromotionCodeIssuer {
  const createCode = async (couponId: string, text: string) => {
    const code = text.trim().toUpperCase();
    if (!/^[A-Z0-9-]{3,32}$/.test(code)) {
      throw new ServiceError(
        "invalid_code",
        "Waffo Pancake promotion codes are 3 to 32 letters, digits or hyphens",
        400,
      );
    }
    return client.createPromotionCode({ couponId, code });
  };

  return {
    async createCoupon(input) {
      const coupon = await client.createCoupon({
        name: input.name.slice(0, MAX_COUPON_NAME),
        percentOff: input.percentOff,
        duration: input.duration,
        ...(input.duration === "repeating"
          ? {
              durationInPeriods: couponPeriods(
                input.durationInMonths ?? 1,
                await client.listProducts(),
                input.appliesToProducts,
              ),
            }
          : {}),
        productIds: input.appliesToProducts,
      });
      return coupon.id;
    },

    async createPromotionCode(input) {
      const { id, code } = await createCode(input.couponId, input.code);
      return { id, code };
    },

    async setPromotionCodeActive(id, active, code) {
      if (!active) {
        await client.deactivatePromotionCode(id);
        return undefined;
      }
      // Turning a code off is final in Waffo, so it comes back as a new one with the same text.
      if (!code) throw new Error("A deactivated Waffo code needs its text and coupon to come back");
      const existing = (
        await client.listPromotionCodes(code.couponId, { code: { eq: code.code.toUpperCase() } })
      ).find((candidate) => candidate.active);
      return existing ? { id: existing.id } : createCode(code.couponId, code.code);
    },

    async isPromotionCodeTaken(code) {
      return (await client.findActiveCodes([code])).size > 0;
    },

    async retrievePromotionCode(id) {
      const found = await client.getPromotionCode(id);
      return found ? { id: found.id, code: found.code, couponId: found.couponId } : null;
    },

    async findPromotionCodes(codes) {
      const matches = await client.findActiveCodes(codes);
      return new Map(
        [...matches].map(([text, { promotionCode, coupon }]) => [
          text.toLowerCase(),
          {
            id: promotionCode.id,
            code: promotionCode.code,
            couponId: coupon.discountType === "percentage" ? coupon.id : null,
          },
        ]),
      );
    },

    async promotionCodeActive(id) {
      return (await client.getPromotionCode(id))?.active ?? null;
    },
  };
}
