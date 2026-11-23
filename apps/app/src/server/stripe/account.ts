import { HANDLED_STRIPE_EVENTS } from "@betterrewards/core";
import { Stripe } from "stripe";

/**
 * Stripe calls made on the owner's behalf outside webhook processing: permission checks for
 * the setup page, catalog import, and (with Coupons/Promotion codes: Write) creating the
 * program coupon and partner promotion codes. Behind an interface so tests use a fake.
 */
export interface StripeAccount {
  checkPermissions(): Promise<PermissionReport>;
  listCatalog(): Promise<CatalogProduct[]>;
  createCoupon(input: {
    name: string;
    percentOff: number;
    duration: "once" | "forever" | "repeating";
    durationInMonths: number | null;
    /** Limits the discount to these Stripe products. Empty = every product. */
    appliesToProducts: readonly string[];
  }): Promise<string>;
  createPromotionCode(input: {
    couponId: string;
    code: string;
    metadata: Record<string, string>;
  }): Promise<{ id: string; code: string }>;
  setPromotionCodeActive(id: string, active: boolean): Promise<void>;
  /** Whether an active promotion code with this text exists in the account (case-insensitive). */
  isPromotionCodeTaken(code: string): Promise<boolean>;
  retrievePromotionCode(id: string): Promise<{ id: string; code: string; couponId: string } | null>;
  /** Whether the code is on in Stripe; null if it no longer exists. Needs read access only. */
  promotionCodeActive(id: string): Promise<boolean | null>;
}

export type CatalogProduct = {
  id: string;
  name: string;
  active: boolean;
  prices: {
    id: string;
    currency: string;
    unitAmount: number | null;
    interval: string | null;
    intervalCount: number | null;
    active: boolean;
  }[];
};

/** One entry per permission the setup guide asks for. `write` ones cannot be probed safely. */
export const PERMISSIONS = [
  { key: "checkout_sessions", label: "Checkout Sessions", access: "read", required: true },
  { key: "invoices", label: "Invoices", access: "read", required: true },
  { key: "charges", label: "Charges", access: "read", required: true },
  { key: "customers", label: "Customers", access: "read", required: true },
  { key: "subscriptions", label: "Subscriptions", access: "read", required: true },
  { key: "disputes", label: "Disputes", access: "read", required: true },
  { key: "products", label: "Products", access: "read", required: true },
  { key: "prices", label: "Prices", access: "read", required: true },
  { key: "coupons", label: "Coupons", access: "write", required: false },
  { key: "promotion_codes", label: "Promotion codes", access: "write", required: false },
  { key: "webhook_endpoints", label: "Webhook Endpoints", access: "read", required: false },
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number]["key"];

export type PermissionReport = {
  keyValid: boolean;
  livemode: boolean | null;
  permissions: Record<PermissionKey, boolean>;
  /** Our endpoint found in the account's webhook endpoints, with missing events listed. */
  webhook: { found: boolean; missingEvents: string[] } | null;
};

const isPermissionError = (error: unknown) => error instanceof Stripe.errors.StripePermissionError;

export function createStripeAccount(stripe: Stripe, webhookUrl: string): StripeAccount {
  return {
    async checkPermissions() {
      // A read call proves the read grant; write grants are only exercised when used
      // (creating objects just to test would leave real coupons behind).
      const probes: Record<PermissionKey, () => Promise<unknown>> = {
        checkout_sessions: () => stripe.checkout.sessions.list({ limit: 1 }),
        invoices: () => stripe.invoices.list({ limit: 1 }),
        charges: () => stripe.charges.list({ limit: 1 }),
        customers: () => stripe.customers.list({ limit: 1 }),
        subscriptions: () => stripe.subscriptions.list({ limit: 1 }),
        disputes: () => stripe.disputes.list({ limit: 1 }),
        products: () => stripe.products.list({ limit: 1 }),
        prices: () => stripe.prices.list({ limit: 1 }),
        coupons: () => stripe.coupons.list({ limit: 1 }),
        promotion_codes: () => stripe.promotionCodes.list({ limit: 1 }),
        webhook_endpoints: () => stripe.webhookEndpoints.list({ limit: 100 }),
      };
      const permissions = {} as Record<PermissionKey, boolean>;
      let livemode: boolean | null = null;
      for (const [key, probe] of Object.entries(probes) as [
        PermissionKey,
        () => Promise<unknown>,
      ][]) {
        try {
          const result = (await probe()) as { data?: { livemode?: boolean }[] };
          permissions[key] = true;
          livemode ??= result.data?.[0]?.livemode ?? null;
        } catch (error) {
          if (error instanceof Stripe.errors.StripeAuthenticationError) {
            return { keyValid: false, livemode: null, permissions, webhook: null };
          }
          if (!isPermissionError(error)) throw error;
          permissions[key] = false;
        }
      }

      let webhook: PermissionReport["webhook"] = null;
      if (permissions.webhook_endpoints) {
        const endpoints = await stripe.webhookEndpoints.list({ limit: 100 });
        const ours = endpoints.data.find((endpoint) => endpoint.url === webhookUrl);
        webhook = ours
          ? {
              found: true,
              missingEvents: ours.enabled_events.includes("*")
                ? []
                : HANDLED_STRIPE_EVENTS.filter((type) => !ours.enabled_events.includes(type)),
            }
          : { found: false, missingEvents: HANDLED_STRIPE_EVENTS };
      }
      return { keyValid: true, livemode, permissions, webhook };
    },

    async listCatalog() {
      const products = new Map<string, CatalogProduct>();
      for await (const product of stripe.products.list({ limit: 100 })) {
        products.set(product.id, {
          id: product.id,
          name: product.name,
          active: product.active,
          prices: [],
        });
      }
      for await (const price of stripe.prices.list({ limit: 100 })) {
        const productId = typeof price.product === "string" ? price.product : price.product.id;
        products.get(productId)?.prices.push({
          id: price.id,
          currency: price.currency,
          unitAmount: price.unit_amount,
          interval: price.recurring?.interval ?? null,
          intervalCount: price.recurring?.interval_count ?? null,
          active: price.active,
        });
      }
      return [...products.values()];
    },

    async createCoupon(input) {
      const coupon = await stripe.coupons.create({
        name: input.name.slice(0, 40),
        percent_off: input.percentOff,
        duration: input.duration,
        ...(input.duration === "repeating" && input.durationInMonths
          ? { duration_in_months: input.durationInMonths }
          : {}),
        ...(input.appliesToProducts.length > 0
          ? { applies_to: { products: [...input.appliesToProducts] } }
          : {}),
        metadata: { source: "betterrewards" },
      });
      return coupon.id;
    },

    async isPromotionCodeTaken(code) {
      const found = await stripe.promotionCodes.list({ code, active: true, limit: 1 });
      return found.data.length > 0;
    },

    async createPromotionCode(input) {
      const promo = await stripe.promotionCodes.create({
        promotion: { type: "coupon", coupon: input.couponId },
        code: input.code,
        metadata: input.metadata,
      });
      return { id: promo.id, code: promo.code };
    },

    async setPromotionCodeActive(id, active) {
      await stripe.promotionCodes.update(id, { active });
    },

    async promotionCodeActive(id) {
      try {
        return (await stripe.promotionCodes.retrieve(id)).active;
      } catch (error) {
        if (
          error instanceof Stripe.errors.StripeInvalidRequestError &&
          error.code === "resource_missing"
        ) {
          return null;
        }
        throw error;
      }
    },

    async retrievePromotionCode(id) {
      try {
        const promo = await stripe.promotionCodes.retrieve(id);
        const coupon = promo.promotion.coupon;
        const couponId = typeof coupon === "string" ? coupon : (coupon?.id ?? null);
        return couponId ? { id: promo.id, code: promo.code, couponId } : null;
      } catch (error) {
        if (error instanceof Stripe.errors.StripeInvalidRequestError) return null;
        throw error;
      }
    },
  };
}
