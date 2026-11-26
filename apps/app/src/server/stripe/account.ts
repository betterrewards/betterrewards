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
  /**
   * Makes sure Stripe sends the handled events to this instance's webhook URL, creating the
   * endpoint when needed (Webhook Endpoints: Write). Stripe reveals a signing secret only at
   * creation, so an endpoint is reused only when the caller still has its secret.
   */
  ensureWebhookEndpoint(input: {
    existingId: string | null;
    haveSecret: boolean;
  }): Promise<EnsureWebhookResult>;
}

export type EnsureWebhookResult =
  /** New endpoint: store its signing secret. */
  | { status: "created"; id: string; secret: string }
  /** Our endpoint is in place (events brought up to date); the stored secret stays valid. */
  | { status: "exists"; id: string }
  /** Someone else's endpoint already uses this URL: its secret has to be pasted by hand. */
  | { status: "conflict" }
  /** The key lacks Webhook Endpoints: Write. */
  | { status: "no_permission" };

/** Marks endpoints betterrewards created, so it only ever replaces its own. */
const CREATED_BY = { created_by: "betterrewards" } as const;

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
  { key: "balance_transactions", label: "Balance Transactions", access: "read", required: true },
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

const isMissing = (error: unknown) =>
  error instanceof Stripe.errors.StripeInvalidRequestError && error.code === "resource_missing";

const handledEvents = () =>
  [...HANDLED_STRIPE_EVENTS] as Stripe.WebhookEndpointCreateParams.EnabledEvent[];

export function createStripeAccount(stripe: Stripe, webhookUrl: string): StripeAccount {
  const hasEndpointAt = async (url: string) => {
    for await (const endpoint of stripe.webhookEndpoints.list({ limit: 100 })) {
      if (endpoint.url === url) return true;
    }
    return false;
  };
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
        balance_transactions: () => stripe.balanceTransactions.list({ limit: 1 }),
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

    async ensureWebhookEndpoint(input) {
      try {
        if (input.existingId && input.haveSecret) {
          try {
            const endpoint = await stripe.webhookEndpoints.retrieve(input.existingId);
            // Ours at an earlier address (the app moved to its own domain): move it, keeping
            // its signing secret, rather than leave it delivering to the old address.
            const moved =
              endpoint.url !== webhookUrl &&
              endpoint.metadata?.created_by === CREATED_BY.created_by &&
              !(await hasEndpointAt(webhookUrl));
            if (endpoint.url === webhookUrl || moved) {
              const missing = endpoint.enabled_events.includes("*")
                ? []
                : HANDLED_STRIPE_EVENTS.filter((type) => !endpoint.enabled_events.includes(type));
              if (moved || missing.length > 0 || endpoint.status === "disabled") {
                await stripe.webhookEndpoints.update(endpoint.id, {
                  url: webhookUrl,
                  enabled_events: handledEvents(),
                  disabled: false,
                });
              }
              return { status: "exists", id: endpoint.id };
            }
          } catch (error) {
            // Deleted in the Dashboard, or a key for another account or mode: create anew.
            if (!isMissing(error)) throw error;
          }
        }

        const sameUrl: Stripe.WebhookEndpoint[] = [];
        for await (const endpoint of stripe.webhookEndpoints.list({ limit: 100 })) {
          if (endpoint.url === webhookUrl) sameUrl.push(endpoint);
        }
        if (sameUrl.some((endpoint) => endpoint.metadata?.created_by !== CREATED_BY.created_by)) {
          return { status: "conflict" };
        }
        // Ours, but its secret is gone (for example after AUTH_SECRET changed): replace it so
        // Stripe never delivers to an endpoint whose signatures we cannot check.
        for (const endpoint of sameUrl) await stripe.webhookEndpoints.del(endpoint.id);

        const created = await stripe.webhookEndpoints.create({
          url: webhookUrl,
          enabled_events: handledEvents(),
          description: "betterrewards: payments, refunds and disputes for partner commissions",
          metadata: { ...CREATED_BY },
        });
        if (!created.secret) throw new Error("Stripe returned no signing secret");
        return { status: "created", id: created.id, secret: created.secret };
      } catch (error) {
        if (isPermissionError(error)) return { status: "no_permission" };
        throw error;
      }
    },
  };
}
