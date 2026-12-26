import { decodeCouponTemplate, encodeCouponTemplate } from "../../web/coupons";
import type { PromotionCodeIssuer } from "../../promotion-codes";
import { ServiceError } from "../../../services/errors";
import type { CreemClient, CreemDiscountRecord } from "./client";

/** The discount's percentage; null for a fixed amount, which our templates cannot hold. */
function percentOffOf(discount: CreemDiscountRecord): number | null {
  if (discount.type !== "percentage") return null;
  const percentOff = discount.percentage ?? discount.amount;
  return typeof percentOff === "number" && percentOff > 0 ? percentOff : null;
}

/**
 * One Creem discount per partner code. The program coupon is stored as an encoded
 * `web/coupons.ts` template (`couponId`); creating a partner code decodes it into a Creem
 * percentage discount with that code.
 */
function templateFromDiscount(discount: CreemDiscountRecord) {
  if (discount.type !== "percentage") {
    throw new ServiceError(
      "unsupported_discount",
      "Only percentage Creem discounts can be mapped to a partner",
      400,
    );
  }
  const percentOff = percentOffOf(discount);
  if (percentOff === null) {
    throw new ServiceError("unsupported_discount", "Creem discount has no percentage", 400);
  }
  return encodeCouponTemplate({
    name: discount.name ?? discount.code,
    percentOff,
    duration: discount.duration ?? "once",
    durationInMonths: discount.duration === "repeating" ? (discount.duration_in_months ?? 1) : null,
    appliesToProducts: discount.applies_to_products ?? [],
  });
}

export function createCreemPromotionCodes(client: CreemClient): PromotionCodeIssuer {
  const issuer: PromotionCodeIssuer = {
    async createCoupon(input) {
      // Creem has no coupon separate from its code: store the reusable template.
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
      let appliesToProducts = template.appliesToProducts;
      if (appliesToProducts.length === 0) {
        // Creem requires at least one product on a discount; an unrestricted program coupon
        // covers the store's current active catalog (a product added later needs a new code).
        const catalog = await client.listCatalog();
        appliesToProducts = catalog
          .filter((product) => product.active)
          .map((product) => product.id);
        if (appliesToProducts.length === 0) {
          throw new ServiceError(
            "no_products",
            "Import Creem products before creating a promotion code",
            400,
          );
        }
      }
      // Creem discount objects have no metadata field; the partner mapping lives in
      // `promotion_codes.external_id` (the discount id) in this instance.
      const discount = await client.createDiscount({
        name: template.name.slice(0, 40),
        code: input.code,
        percentOff: template.percentOff,
        duration: template.duration,
        durationInMonths: template.durationInMonths,
        appliesToProducts,
      });
      return { id: discount.id, code: discount.code };
    },

    async setPromotionCodeActive(id, active, code) {
      if (!active) {
        // Creem can only delete a discount (see the client's `disableDiscount`).
        await client.disableDiscount(id);
        return undefined;
      }
      const existing = await client.getDiscount(id);
      if (existing?.status === "active") return undefined;
      // Turned off (deleted): make the same code again from the program's coupon template and
      // hand back the new id for the caller to record.
      if (!code) throw new Error("A deleted Creem discount needs its code and coupon to come back");
      return issuer.createPromotionCode({
        couponId: code.couponId,
        code: code.code,
        metadata: code.metadata,
      });
    },

    async isPromotionCodeTaken(code) {
      return (await client.findActiveDiscountByCode(code)) !== null;
    },

    async retrievePromotionCode(id) {
      const discount = await client.getDiscount(id);
      if (!discount) return null;
      return {
        id: discount.id,
        code: discount.code,
        couponId: templateFromDiscount(discount),
      };
    },

    async findPromotionCodes(codes) {
      const found = new Map<string, { id: string; code: string; couponId: string | null }>();
      for (const code of codes) {
        // Whether Creem's lookup ignores case is not documented: codes are usually in capitals.
        const capitals = code.toUpperCase();
        const discount =
          (await client.findActiveDiscountByCode(code)) ??
          (capitals === code ? null : await client.findActiveDiscountByCode(capitals));
        if (!discount) continue;
        found.set(code.toLowerCase(), {
          id: discount.id,
          code: discount.code,
          couponId: percentOffOf(discount) === null ? null : templateFromDiscount(discount),
        });
      }
      return found;
    },

    async promotionCodeActive(id) {
      const discount = await client.getDiscount(id);
      if (!discount) return null;
      return discount.status === "active";
    },
  };
  return issuer;
}
