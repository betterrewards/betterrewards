import { decodeCouponTemplate, encodeCouponTemplate } from "../../web/coupons";
import type { PromotionCodeIssuer } from "../../promotion-codes";
import { ServiceError } from "../../../services/errors";
import type { CreemClient, CreemDiscountRecord } from "./client";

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
  const percentOff = discount.percentage ?? discount.amount;
  if (typeof percentOff !== "number" || percentOff <= 0) {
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
  return {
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

    async setPromotionCodeActive(id, active) {
      if (!active) {
        // No active flag on Creem discounts: the client expires the code instead of deleting
        // it, so restoring a program or re-approving a partner can turn it back on.
        await client.disableDiscount(id);
        return;
      }
      const existing = await client.getDiscount(id);
      if (!existing) throw new Error("Creem discount not found");
      if (existing.status === "active") return;
      if (existing.status === "deleted") {
        // Only someone deleting it in Creem's dashboard gets here.
        throw new Error("A deleted Creem discount cannot be re-enabled");
      }
      await client.enableDiscount(id);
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

    async promotionCodeActive(id) {
      const discount = await client.getDiscount(id);
      if (!discount) return null;
      return discount.status === "active";
    },
  };
}
