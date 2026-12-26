import { decodeCouponTemplate, encodeCouponTemplate } from "../../web/coupons";
import type { PromotionCodeIssuer } from "../../promotion-codes";
import {
  isPolarDiscountActive,
  isPolarAuthError,
  type PolarClient,
  type PolarDiscount,
} from "./client";

/** Polar's discount codes accept 3 to 256 alphanumeric characters. */
function polarDiscountCode(code: string): string {
  const cleaned = code.replace(/[^A-Za-z0-9]/g, "").slice(0, 256);
  if (cleaned.length < 3) {
    throw new Error("A Polar discount code needs at least 3 letters or digits");
  }
  return cleaned;
}

function productIdsOf(discount: PolarDiscount): string[] {
  const ids: string[] = [];
  for (const product of discount.products ?? []) {
    if (typeof product === "string") ids.push(product);
    else if (typeof product?.id === "string") ids.push(product.id);
  }
  return ids;
}

/** Renders a provider discount back into the opaque coupon template stored on programs. */
function couponTemplateOf(discount: PolarDiscount): string | null {
  if (
    discount.type !== "percentage" ||
    typeof discount.basis_points !== "number" ||
    (discount.duration !== "once" &&
      discount.duration !== "forever" &&
      discount.duration !== "repeating")
  ) {
    return null;
  }
  const durationInMonths =
    discount.duration === "repeating" && typeof discount.duration_in_months === "number"
      ? discount.duration_in_months
      : null;
  try {
    return encodeCouponTemplate({
      name: discount.name ?? discount.id,
      percentOff: discount.basis_points / 100,
      duration: discount.duration,
      durationInMonths,
      appliesToProducts: productIdsOf(discount),
    });
  } catch {
    return null;
  }
}

/**
 * Polar has one discount object per code, so a program's coupon is an encoded template until a
 * partner code is created from it. Toggling a code sets its `ends_at` (Polar has no active flag).
 */
export function createPolarPromotionCodes(client: PolarClient): PromotionCodeIssuer {
  return {
    async createCoupon(input) {
      return encodeCouponTemplate({
        name: input.name,
        percentOff: input.percentOff,
        duration: input.duration,
        durationInMonths: input.durationInMonths,
        appliesToProducts: input.appliesToProducts,
      });
    },

    async createPromotionCode(input) {
      const template = decodeCouponTemplate(input.couponId);
      const code = polarDiscountCode(input.code);
      try {
        const discount = await client.createDiscount({
          name: template.name,
          type: "percentage",
          basis_points: Math.round(template.percentOff * 100),
          duration: template.duration,
          ...(template.duration === "repeating" && template.durationInMonths !== null
            ? { duration_in_months: template.durationInMonths }
            : {}),
          code,
          ...(template.appliesToProducts.length > 0
            ? { products: template.appliesToProducts }
            : {}),
          metadata: input.metadata,
        });
        return { id: discount.id, code: discount.code ?? code };
      } catch (error) {
        if (isPolarAuthError(error)) {
          throw new Error("Polar did not allow creating a discount", { cause: error });
        }
        throw error;
      }
    },

    async setPromotionCodeActive(id, active) {
      await client.setDiscountActive(id, active);
    },

    async isPromotionCodeTaken(code) {
      if (!/^[A-Za-z0-9]{3,256}$/.test(code.trim())) return false;
      return (await client.findActiveDiscountByCode(code)) !== null;
    },

    async findPromotionCodes(codes) {
      // Polar cannot look a code up by its text: one listing answers all of them.
      const wanted = new Set(codes.map((code) => code.toLowerCase()));
      const now = new Date();
      return new Map(
        (await client.listDiscounts()).flatMap((discount) => {
          const key = discount.code?.toLowerCase();
          if (!discount.code || !key || !wanted.has(key) || !isPolarDiscountActive(discount, now)) {
            return [];
          }
          const couponId = couponTemplateOf(discount) ?? discount.id;
          return [[key, { id: discount.id, code: discount.code, couponId }] as const];
        }),
      );
    },

    async promotionCodeActive(id) {
      const discount = await client.getDiscount(id);
      if (!discount) return null;
      return isPolarDiscountActive(discount, new Date());
    },

    async retrievePromotionCode(id) {
      const discount = await client.getDiscount(id);
      if (!discount || !discount.code) return null;
      return {
        id: discount.id,
        code: discount.code,
        // Programs only create percentage discounts; a foreign fixed discount maps by id.
        couponId: couponTemplateOf(discount) ?? discount.id,
      };
    },
  };
}
