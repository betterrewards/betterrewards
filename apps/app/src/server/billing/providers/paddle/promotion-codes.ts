import type { Database } from "../../../db/index";
import type { CouponDuration, CouponTemplateInput } from "../../web/coupons";
import { decodeCouponTemplate, encodeCouponTemplate } from "../../web/coupons";
import type { PromotionCodeIssuer } from "../../promotion-codes";
import { createPaddleClient, type PaddleClient, type PaddleDiscount } from "./client";
import { paddleCredentials } from "./config";
import type { PaddleEnv } from "./env";

/** Rebuilds the instance's coupon template from a Paddle percentage discount. */
export function couponTemplateFromDiscount(discount: PaddleDiscount): string | null {
  if (discount.type !== "percentage" || !discount.code) return null;
  const percentOff = Number(discount.amount);
  if (!Number.isFinite(percentOff) || percentOff <= 0 || percentOff > 100) return null;
  let duration: CouponDuration = "once";
  let durationInMonths: number | null = null;
  if (discount.recur) {
    if (discount.maximum_recurring_intervals === null) {
      duration = "forever";
    } else {
      duration = "repeating";
      durationInMonths = discount.maximum_recurring_intervals;
    }
  }
  const input: CouponTemplateInput = {
    name: (discount.description || discount.code || discount.id).slice(0, 200),
    percentOff,
    duration,
    durationInMonths,
    appliesToProducts: discount.restrict_to ?? [],
  };
  return encodeCouponTemplate(input);
}

function formatPercent(percentOff: number): string {
  return String(percentOff);
}

function discountBodyFromTemplate(
  template: ReturnType<typeof decodeCouponTemplate>,
  code: string,
  metadata: Record<string, string>,
) {
  if (!/^[A-Za-z0-9]{1,32}$/.test(code)) {
    throw new Error("A Paddle discount code uses 1 to 32 letters or digits");
  }
  return {
    description: template.name.slice(0, 500),
    amount: formatPercent(template.percentOff),
    code,
    recur: template.duration !== "once",
    ...(template.duration === "repeating" && template.durationInMonths !== null
      ? { maximumRecurringIntervals: template.durationInMonths }
      : {}),
    restrictTo: template.appliesToProducts,
    customData: { source: "betterrewards", ...metadata },
  };
}

/** A `PromotionCodeIssuer` over Paddle percentage discounts (one discount per code). */
export function createPaddlePromotionCodes(client: PaddleClient): PromotionCodeIssuer {
  return {
    async createCoupon(input) {
      return encodeCouponTemplate(input);
    },

    async createPromotionCode(input) {
      const template = decodeCouponTemplate(input.couponId);
      const discount = await client.createDiscount(
        discountBodyFromTemplate(template, input.code, input.metadata),
      );
      return { id: discount.id, code: discount.code ?? input.code };
    },

    async setPromotionCodeActive(id, active) {
      await client.updateDiscount(id, { status: active ? "active" : "archived" });
    },

    async isPromotionCodeTaken(code) {
      const wanted = code.trim();
      if (!wanted) return false;
      const discount = await client.findDiscountByCode(wanted);
      return discount !== null && discount.code?.toLowerCase() === wanted.toLowerCase();
    },

    async retrievePromotionCode(id) {
      const discount = await client.getDiscount(id);
      if (!discount || !discount.code) return null;
      const couponId = couponTemplateFromDiscount(discount);
      if (!couponId) return null;
      return { id: discount.id, code: discount.code, couponId };
    },

    async findPromotionCodes(codes) {
      const found = new Map<string, { id: string; code: string; couponId: string | null }>();
      for (const code of codes) {
        const discount = await client.findActiveDiscountByCode(code);
        if (!discount?.code) continue;
        found.set(code.toLowerCase(), {
          id: discount.id,
          code: discount.code,
          couponId: couponTemplateFromDiscount(discount),
        });
      }
      return found;
    },

    async promotionCodeActive(id) {
      const discount = await client.getDiscount(id);
      if (!discount) return null;
      return discount.status === "active" && discount.enabled_for_checkout;
    },
  };
}

/** Paddle's issuer when an API key is configured; null otherwise. */
export async function paddlePromotionCodes(
  db: Database,
  env: PaddleEnv,
  options: { fetch?: typeof fetch } = {},
): Promise<PromotionCodeIssuer | null> {
  const credentials = await paddleCredentials.read(db, env);
  if (!credentials.apiKey) return null;
  return createPaddlePromotionCodes(
    createPaddleClient({
      apiKey: credentials.apiKey,
      mode: credentials.mode,
      fetch: options.fetch,
    }),
  );
}
