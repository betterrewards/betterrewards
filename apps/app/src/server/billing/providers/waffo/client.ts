import { importRsaKey, type WaffoEnvironment, waffoAmountMinor } from "@betterrewards/waffo";
import type { ProviderMode } from "../../../provider-config";
import type { WebCatalogProduct } from "../../web/catalog";

/**
 * Waffo Pancake API client. No SDK: every call is a POST signed with the merchant's RSA key
 * (https://docs.waffo.ai/api-reference/authentication); reads go through GraphQL. One host serves
 * both environments, and the key itself belongs to one of them.
 */

export const WAFFO_API_BASE = "https://api.waffo.ai";
const PAGE = 100;

export class WaffoApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "WaffoApiError";
    this.status = status;
  }
}

export type WaffoStore = { id: string; name: string | null };

export type WaffoOrderDiscount = {
  couponId: string | null;
  promotionCodeId: string | null;
} | null;

/** What a payment's webhook leaves out: the product, the discount code and the order's dates. */
export type WaffoPaymentFacts = {
  productId: string | null;
  discount: WaffoOrderDiscount;
  orderCreatedAt: string | null;
  /** Null for a one-time order. */
  currentPeriodEnd: string | null;
};

export type WaffoSubscriptionFacts = WaffoPaymentFacts & { isInTrial: boolean };

export type WaffoCoupon = {
  id: string;
  name: string | null;
  code: string | null;
  defaultPromotionCodeId: string | null;
  status: string;
  discountType: string | null;
};

export type WaffoPromotionCode = { id: string; code: string; couponId: string; active: boolean };

export type WaffoProduct = {
  id: string;
  name: string | null;
  status: string | null;
  /** Null for a one-time product. */
  billingPeriod: string | null;
  prices: { currency: string; priceInfo: { amount: string | null } | null }[] | null;
};

export type WaffoWebhook = {
  id: string;
  channel: string;
  url: string;
  events: string[] | null;
  testMode: boolean;
};

export type WaffoClient = ReturnType<typeof createWaffoClient>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function errorMessage(body: unknown): string | null {
  if (!isRecord(body) || !Array.isArray(body.errors)) return null;
  const messages = body.errors.flatMap((error: unknown) =>
    isRecord(error) && typeof error.message === "string" ? [error.message] : [],
  );
  return messages.length > 0 ? messages.join("; ") : null;
}

const INTERVALS: Record<string, { interval: string; intervalCount: number }> = {
  weekly: { interval: "week", intervalCount: 1 },
  monthly: { interval: "month", intervalCount: 1 },
  quarterly: { interval: "month", intervalCount: 3 },
  yearly: { interval: "year", intervalCount: 1 },
};

function catalogProduct(product: WaffoProduct): WebCatalogProduct {
  const period = product.billingPeriod ? INTERVALS[product.billingPeriod] : undefined;
  return {
    id: product.id,
    name: product.name ?? product.id,
    active: product.status !== "inactive",
    // Waffo has one price per currency and gives it no id of its own.
    prices: (product.prices ?? []).map((price) => ({
      id: `${product.id}_${price.currency.toLowerCase()}`,
      currency: price.currency.toLowerCase(),
      unitAmount: waffoAmountMinor(price.priceInfo?.amount, price.currency),
      interval: period?.interval ?? null,
      intervalCount: period?.intervalCount ?? null,
      active: true,
    })),
  };
}

const ORDER_FIELDS = "createdAt discount { couponId promotionCodeId }";
type OrderNode = { createdAt: string | null; discount: WaffoOrderDiscount };
type SubscriptionNode = OrderNode & {
  isInTrial: boolean | null;
  currentPeriodEnd: string | null;
  subscriptionProduct: { id: string } | null;
};

function subscriptionFacts(order: SubscriptionNode): WaffoSubscriptionFacts {
  return {
    productId: order.subscriptionProduct?.id ?? null,
    discount: order.discount,
    orderCreatedAt: order.createdAt,
    currentPeriodEnd: order.currentPeriodEnd,
    isInTrial: order.isInTrial === true,
  };
}

const COUPON_FIELDS = "id name code defaultPromotionCodeId status discountType";

/** The code a coupon was created with, which Waffo keeps apart from its other codes. */
function ownCode(coupon: WaffoCoupon): WaffoPromotionCode | null {
  return coupon.code && coupon.defaultPromotionCodeId
    ? {
        id: coupon.defaultPromotionCodeId,
        code: coupon.code,
        couponId: coupon.id,
        active: coupon.status === "active",
      }
    : null;
}

const base64 = (bytes: ArrayBuffer) => Buffer.from(bytes).toString("base64");

export function createWaffoClient(options: {
  merchantId: string;
  privateKey: string;
  /** Empty only while a new connection finds out which store to follow. */
  storeId: string;
  mode: ProviderMode;
  fetch?: typeof fetch;
  now?: () => Date;
}) {
  const fetchFn: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const now = options.now ?? (() => new Date());
  const { storeId } = options;
  let signingKey: ReturnType<typeof importRsaKey> | null = null;

  async function post(path: string, payload: unknown): Promise<unknown> {
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(now().getTime() / 1000));
    const encoder = new TextEncoder();
    const bodyHash = base64(await crypto.subtle.digest("SHA-256", encoder.encode(body)));
    signingKey ??= importRsaKey(options.privateKey, "sign");
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      await signingKey,
      encoder.encode(`POST\n${path}\n${timestamp}\n${bodyHash}`),
    );
    const response = await fetchFn(`${WAFFO_API_BASE}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-merchant-id": options.merchantId,
        "x-timestamp": timestamp,
        "x-signature": base64(signature),
      },
      body,
    });
    const parsed: unknown = await response.json().catch(() => null);
    const message = errorMessage(parsed);
    // GraphQL answers 200 with `errors` when a query fails.
    if (!response.ok || message || !isRecord(parsed)) {
      throw new WaffoApiError(
        response.ok ? 502 : response.status,
        message ?? `Waffo API returned HTTP ${response.status}`,
      );
    }
    return parsed.data;
  }

  async function action<T>(name: string, payload: Record<string, unknown>): Promise<T> {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- callers type each endpoint's response
    return (await post(`/v1/actions/${name}`, payload)) as T;
  }

  async function query<T>(source: string, variables: Record<string, unknown> = {}): Promise<T> {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- callers type each query's result
    return (await post("/v1/graphql", { query: source, variables })) as T;
  }

  /** Every row of a paged list query, whose variables are `$limit` and `$offset`. */
  async function all<T>(source: string, field: string, variables: Record<string, unknown> = {}) {
    const rows: T[] = [];
    for (;;) {
      const page =
        (
          await query<Record<string, T[] | null>>(source, {
            ...variables,
            limit: PAGE,
            offset: rows.length,
          })
        )[field] ?? [];
      rows.push(...page);
      if (page.length < PAGE) return rows;
    }
  }

  const listCoupons = (filter?: Record<string, unknown>) =>
    all<WaffoCoupon>(
      `query($store: String!, $limit: Int, $offset: Int, $filter: CouponFilter) {
        coupons(storeId: $store, limit: $limit, offset: $offset, filter: $filter) { ${COUPON_FIELDS} }
      }`,
      "coupons",
      { store: storeId, filter: filter ?? null },
    );

  /** A coupon's codes matching `filter`. Its own (default) code is not among them. */
  async function listPromotionCodes(
    couponId: string,
    filter: Record<string, unknown>,
  ): Promise<WaffoPromotionCode[]> {
    const { promotionCodes } = await query<{
      promotionCodes: { id: string; code: string; status: string }[] | null;
    }>(
      `query($coupon: String!, $filter: PromotionCodeFilter) {
        promotionCodes(couponId: $coupon, limit: ${PAGE}, filter: $filter) { id code status }
      }`,
      { coupon: couponId, filter },
    );
    return (promotionCodes ?? []).map(({ id, code, status }) => ({
      id,
      code,
      couponId,
      active: status === "active",
    }));
  }

  async function listProducts(): Promise<WaffoProduct[]> {
    const price = "prices { currency priceInfo { amount } }";
    const [subscriptions, onetime] = await Promise.all([
      all<WaffoProduct>(
        `query($store: String!, $limit: Int, $offset: Int) {
          subscriptionProducts(storeId: $store, limit: $limit, offset: $offset) { id name status billingPeriod ${price} }
        }`,
        "subscriptionProducts",
        { store: storeId },
      ),
      all<Omit<WaffoProduct, "billingPeriod">>(
        `query($store: String!, $limit: Int, $offset: Int) {
          onetimeProducts(storeId: $store, limit: $limit, offset: $offset) { id name status ${price} }
        }`,
        "onetimeProducts",
        { store: storeId },
      ),
    ]);
    return [...subscriptions, ...onetime.map((product) => ({ ...product, billingPeriod: null }))];
  }

  return {
    mode: options.mode,
    storeId,

    /** The merchant's stores, and the environment its key was created for when Waffo tells. */
    async account(): Promise<{ stores: WaffoStore[]; environment: WaffoEnvironment | null }> {
      const stores = await all<WaffoStore>(
        "query($limit: Int, $offset: Int) { stores(limit: $limit, offset: $offset) { id name } }",
        "stores",
      );
      const { apiKeys } = await query<{ apiKeys: { environment: string }[] | null }>(
        "{ apiKeys { environment } }",
      );
      const environments = [...new Set((apiKeys ?? []).map((key) => key.environment))];
      const [environment] = environments;
      return {
        stores,
        environment:
          environments.length === 1 && (environment === "test" || environment === "prod")
            ? environment
            : null,
      };
    },

    async getPayment(id: string): Promise<WaffoPaymentFacts | null> {
      const { payment } = await query<{
        payment: {
          onetimeOrder: (OrderNode & { onetimeProduct: { id: string } | null }) | null;
          subscriptionOrder: SubscriptionNode | null;
        } | null;
      }>(
        `query($id: String!) {
          payment(id: $id) {
            onetimeOrder { ${ORDER_FIELDS} onetimeProduct { id } }
            subscriptionOrder { ${ORDER_FIELDS} isInTrial currentPeriodEnd subscriptionProduct { id } }
          }
        }`,
        { id },
      );
      if (payment?.subscriptionOrder) return subscriptionFacts(payment.subscriptionOrder);
      if (!payment?.onetimeOrder) return null;
      const order = payment.onetimeOrder;
      return {
        productId: order.onetimeProduct?.id ?? null,
        discount: order.discount,
        orderCreatedAt: order.createdAt,
        currentPeriodEnd: null,
      };
    },

    async getSubscription(orderId: string): Promise<WaffoSubscriptionFacts | null> {
      const { subscriptionOrder } = await query<{ subscriptionOrder: SubscriptionNode | null }>(
        `query($id: String!) {
          subscriptionOrder(id: $id) { ${ORDER_FIELDS} isInTrial currentPeriodEnd subscriptionProduct { id } }
        }`,
        { id: orderId },
      );
      return subscriptionOrder ? subscriptionFacts(subscriptionOrder) : null;
    },

    listProducts,

    async listCatalog(): Promise<WebCatalogProduct[]> {
      return (await listProducts()).map(catalogProduct);
    },

    async createCoupon(input: {
      name: string;
      percentOff: number;
      duration: "once" | "repeating" | "forever";
      durationInPeriods?: number;
      productIds: readonly string[];
    }): Promise<{ id: string }> {
      const { coupon } = await action<{ coupon: { id: string } }>("coupon/create-coupon", {
        storeId,
        name: input.name,
        discount: { type: "percentage", percentOff: input.percentOff },
        duration: input.duration,
        ...(input.duration === "repeating" ? { durationInPeriods: input.durationInPeriods } : {}),
        ...(input.productIds.length > 0 ? { productIds: [...input.productIds] } : {}),
      });
      return coupon;
    },

    async createPromotionCode(input: { couponId: string; code: string }) {
      const { promotionCode } = await action<{ promotionCode: { id: string; code: string } }>(
        "promotion-code/create-promotion-code",
        input,
      );
      return promotionCode;
    },

    /** Permanent: a code cannot be turned back on, only created again. */
    async deactivatePromotionCode(id: string): Promise<void> {
      await action("promotion-code/deactivate-promotion-code", { id });
    },

    listPromotionCodes,

    /** The working codes among these texts (case-insensitive), by the upper-case text. */
    async findActiveCodes(texts: readonly string[]) {
      const found = new Map<string, { promotionCode: WaffoPromotionCode; coupon: WaffoCoupon }>();
      const wanted = [...new Set(texts.map((text) => text.trim().toUpperCase()))];
      for (let start = 0; start < wanted.length; start += PAGE) {
        const codes = wanted.slice(start, start + PAGE);
        for (const coupon of await listCoupons({ anyCode: { in: codes } })) {
          if (coupon.status !== "active") continue;
          const own = ownCode(coupon);
          const others = await listPromotionCodes(coupon.id, {
            code: { in: codes },
            status: { eq: "active" },
          });
          for (const promotionCode of own ? [own, ...others] : others) {
            if (codes.includes(promotionCode.code)) {
              found.set(promotionCode.code, { promotionCode, coupon });
            }
          }
        }
      }
      return found;
    },

    /** A code by its id. Waffo only looks codes up within a coupon, so every coupon is asked. */
    async getPromotionCode(id: string): Promise<WaffoPromotionCode | null> {
      const coupons = await listCoupons();
      const own = coupons.map(ownCode).find((code) => code?.id === id);
      if (own) return own;
      for (const coupon of coupons) {
        const [found] = await listPromotionCodes(coupon.id, { id: { eq: id } });
        if (found) return { ...found, active: found.active && coupon.status === "active" };
      }
      return null;
    },

    listWebhooks(): Promise<WaffoWebhook[]> {
      return all<WaffoWebhook>(
        `query($store: String!, $limit: Int, $offset: Int) {
          storeWebhooks(storeId: $store, limit: $limit, offset: $offset) { id channel url events testMode }
        }`,
        "storeWebhooks",
        { store: storeId },
      );
    },

    async createWebhook(input: { url: string; events: readonly string[] }): Promise<string> {
      const { webhook } = await action<{ webhook: { id: string } }>("store/add-webhook", {
        storeId,
        channel: "http",
        url: input.url,
        events: [...input.events],
        testMode: options.mode === "sandbox",
      });
      return webhook.id;
    },

    async updateWebhook(id: string, input: { url: string; events: readonly string[] }) {
      await action("store/update-webhook", { id, url: input.url, events: [...input.events] });
    },

    async deleteWebhook(id: string): Promise<void> {
      await action("store/remove-webhook", { id });
    },
  };
}
