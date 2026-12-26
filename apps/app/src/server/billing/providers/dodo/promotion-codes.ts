import { decodeCouponTemplate, encodeCouponTemplate } from "../../web/coupons";
import type { PromotionCodeIssuer } from "../../promotion-codes";
import { ServiceError } from "../../../services/errors";
import { DodoApiError, type DodoClient, type DodoDiscount, type DodoMetadataValue } from "./client";

/** Marker in discount metadata so disabling (moving `expires_at` into the past) is reversible. */
export const DODO_DISABLED_EXPIRES_AT = "1970-01-01T00:00:00.000Z";
export const DODO_DISABLED_METADATA_KEY = "betterrewards_disabled_expires_at";

const MAX_CODE_LENGTH = 16;
const MIN_CODE_LENGTH = 3;

function metadataStrings(
  metadata: Record<string, DodoMetadataValue> | null | undefined,
): Record<string, DodoMetadataValue> {
  return Object.fromEntries(
    Object.entries(metadata ?? {}).map(([key, value]) => [
      key,
      typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        ? value
        : String(value),
    ]),
  );
}

function normalizeCode(code: string): string {
  const normalized = code.trim().toUpperCase();
  if (normalized.length < MIN_CODE_LENGTH || normalized.length > MAX_CODE_LENGTH) {
    throw new ServiceError(
      "invalid_code",
      "Dodo Payments discount codes must be 3 to 16 characters",
      400,
    );
  }
  return normalized;
}

function activeNow(discount: DodoDiscount, now: Date): boolean {
  const startsAt = discount.starts_at ? Date.parse(discount.starts_at) : null;
  if (startsAt !== null && Number.isFinite(startsAt) && startsAt > now.getTime()) return false;
  const expiresAt = discount.expires_at ? Date.parse(discount.expires_at) : null;
  if (expiresAt !== null && Number.isFinite(expiresAt) && expiresAt <= now.getTime()) return false;
  if (
    typeof discount.usage_limit === "number" &&
    discount.usage_limit > 0 &&
    (discount.times_used ?? 0) >= discount.usage_limit
  ) {
    return false;
  }
  return true;
}

/** Converts a Dodo percentage discount back into the opaque coupon template. */
export function discountToCouponTemplate(discount: DodoDiscount): string | null {
  if (discount.type !== "percentage") return null;
  const percentOff = discount.amount / 100;
  const cycles = discount.subscription_cycles;
  const duration = cycles == null ? "forever" : cycles <= 1 ? "once" : "repeating";
  try {
    return encodeCouponTemplate({
      name: (discount.name?.trim() || discount.code || discount.discount_id).slice(0, 200),
      percentOff,
      duration,
      durationInMonths: duration === "repeating" ? (cycles ?? null) : null,
      appliesToProducts: discount.restricted_to ?? [],
    });
  } catch {
    return null;
  }
}

/**
 * Dodo Payments keeps one discount object per code (no coupon/code split). A program's coupon
 * is the shared encoded template; creating a partner code decodes it into a percentage discount
 * with that code. Toggling active moves `expires_at` (Dodo has no active flag and DELETE is
 * irreversible), preserving the owner's original expiry in metadata so enabling restores it.
 * Docs: https://docs.dodopayments.com/features/discount-codes
 */
export function createDodoPromotionCodeIssuer(
  client: DodoClient,
  now: () => Date = () => new Date(),
): PromotionCodeIssuer {
  return {
    async createCoupon(input) {
      return encodeCouponTemplate(input);
    },

    async isPromotionCodeTaken(code) {
      const discount = await client.getDiscountByCode(code.trim().toUpperCase());
      return discount !== null && activeNow(discount, now());
    },

    async createPromotionCode(input) {
      const template = decodeCouponTemplate(input.couponId);
      const code = normalizeCode(input.code);
      const discount = await client.createDiscount({
        type: "percentage",
        amount: Math.round(template.percentOff * 100),
        code,
        name: template.name.slice(0, 200),
        ...(template.appliesToProducts.length > 0
          ? { restricted_to: [...template.appliesToProducts] }
          : {}),
        ...(template.duration === "once"
          ? { subscription_cycles: 1 }
          : template.duration === "repeating" && template.durationInMonths
            ? { subscription_cycles: template.durationInMonths }
            : {}),
        preserve_on_plan_change: true,
        metadata: { ...input.metadata },
      });
      return { id: discount.discount_id, code: discount.code ?? code };
    },

    async setPromotionCodeActive(id, active) {
      const discount = await client.getDiscount(id);
      if (!discount) {
        throw new DodoApiError(404, "Dodo Payments discount not found");
      }
      const metadata = metadataStrings(discount.metadata);
      const stored = metadata[DODO_DISABLED_METADATA_KEY];
      const hasMarker = typeof stored === "string";
      // Compared as a time: Dodo answers `1970-01-01T00:00:00Z`, without the milliseconds sent.
      const isDisabled =
        (discount.expires_at != null &&
          Date.parse(discount.expires_at) === Date.parse(DODO_DISABLED_EXPIRES_AT)) ||
        hasMarker;
      if (active) {
        if (!isDisabled) return;
        const original = typeof stored === "string" && stored.length > 0 ? stored : null;
        const nextMetadata = { ...metadata };
        delete nextMetadata[DODO_DISABLED_METADATA_KEY];
        await client.updateDiscount(id, {
          expires_at: original,
          metadata: nextMetadata,
        });
        return;
      }
      if (isDisabled) return;
      await client.updateDiscount(id, {
        expires_at: DODO_DISABLED_EXPIRES_AT,
        metadata: { ...metadata, [DODO_DISABLED_METADATA_KEY]: discount.expires_at ?? "" },
      });
    },

    async retrievePromotionCode(id) {
      const discount = await client.getDiscount(id);
      if (!discount) return null;
      const couponId = discountToCouponTemplate(discount);
      if (!couponId) return null;
      return { id: discount.discount_id, code: discount.code, couponId };
    },

    async findPromotionCodes(codes) {
      const found = new Map<string, { id: string; code: string; couponId: string | null }>();
      for (const code of codes) {
        const discount = await client.getDiscountByCode(code.toUpperCase());
        if (!discount || !activeNow(discount, now())) continue;
        found.set(code.toLowerCase(), {
          id: discount.discount_id,
          code: discount.code,
          couponId: discountToCouponTemplate(discount),
        });
      }
      return found;
    },

    async promotionCodeActive(id) {
      const discount = await client.getDiscount(id);
      if (!discount) return null;
      return activeNow(discount, now());
    },
  };
}
