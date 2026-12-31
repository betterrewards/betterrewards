import { generateKeyPairSync, sign } from "node:crypto";
import type {
  WaffoCoupon,
  WaffoProduct,
  WaffoPromotionCode,
  WaffoWebhook,
} from "~/server/billing/providers/waffo/client";
import type { WebhookSigner } from "../helpers/web-billing";
import { NOW } from "../helpers/clock";

/** Payloads shaped like deliveries captured from Waffo's test environment. */

export const WAFFO_STORE = "STO_br_test";
export const WAFFO_MERCHANT = "MER_br_test";

function rsaKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    privateKey,
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    // The dashboard downloads the private key as Base64 without a PEM header.
    privateBase64: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
  };
}

/** Stands in for Waffo's platform key (WAFFO_WEBHOOK_PUBLIC_KEY). */
export const WAFFO_PLATFORM_KEY = rsaKeyPair();
/** The merchant's API key. */
export const WAFFO_API_KEY = rsaKeyPair();

export const waffoSigner: WebhookSigner = ({ body, timestamp }) => {
  const signed = `${timestamp * 1000}.${body}`;
  const signature = sign("RSA-SHA256", Buffer.from(signed), WAFFO_PLATFORM_KEY.privateKey);
  return { "x-waffo-signature": `t=${timestamp * 1000},v1=${signature.toString("base64")}` };
};

export function waffoEvent(
  eventType: string,
  id: string,
  data: Record<string, unknown>,
  input: { at?: Date; eventId?: string; storeId?: string; mode?: string } = {},
) {
  return {
    id,
    timestamp: (input.at ?? NOW).toISOString(),
    eventType,
    eventId: input.eventId ?? id,
    storeId: input.storeId ?? WAFFO_STORE,
    storeName: "Test store",
    mode: input.mode ?? "test",
    data,
  };
}

export type WaffoSale = {
  paymentId: string;
  orderId: string;
  email?: string;
  clickId?: string | null;
  total?: string;
  tax?: string;
  currency?: string;
  at?: Date;
};

const order = (sale: WaffoSale) => ({
  orderId: sale.orderId,
  buyerEmail: sale.email ?? "buyer@example.com",
  currency: sale.currency ?? "USD",
  orderMetadata: sale.clickId ? { betterrewards_referral: sale.clickId } : {},
  productMetadata: {},
  productName: "Pro",
});

/** `order.completed` (one-time) or `subscription.payment_succeeded` (first charge or renewal). */
export function waffoPaid(
  eventType: "order.completed" | "subscription.payment_succeeded",
  sale: WaffoSale,
) {
  const total = sale.total ?? "12.10";
  const taxAmount = sale.tax ?? "2.10";
  const at = sale.at ?? NOW;
  return waffoEvent(
    eventType,
    sale.paymentId,
    {
      ...order(sale),
      chargedAmount: total,
      amount: total,
      taxAmount,
      listPrice: { total, taxAmount, discountAmount: "0.00" },
      paymentId: sale.paymentId,
      paymentStatus: "succeeded",
      paymentTimestamp: at.toISOString(),
    },
    { at },
  );
}

export function waffoRefunded(refundId: string, sale: WaffoSale, refundedAmount: string) {
  const total = sale.total ?? "12.10";
  return waffoEvent(
    "refund.succeeded",
    refundId,
    {
      ...order(sale),
      refundedAmount,
      amount: refundedAmount,
      originalChargedAmount: total,
      originalPayment: { total, taxAmount: sale.tax ?? "2.10" },
      paymentId: sale.paymentId,
      refundStatus: "succeeded",
      refundReason: "requested_by_customer",
    },
    { at: sale.at ?? NOW },
  );
}

export function waffoChargeback(
  eventType: "chargeback.filed" | "chargeback.updated",
  sale: WaffoSale,
  chargeback: {
    id: string;
    status: string;
    lifeCycle?: string;
    amount?: string;
    eventId?: string;
  },
) {
  return waffoEvent(
    eventType,
    chargeback.id,
    {
      ...order(sale),
      amount: sale.total ?? "12.10",
      paymentId: sale.paymentId,
      chargeback: {
        chargebackId: chargeback.id,
        lifeCycle: chargeback.lifeCycle ?? "FIRST_CYCLE",
        status: chargeback.status,
        disputedAmount: chargeback.amount ?? sale.total ?? "12.10",
        currency: sale.currency ?? "USD",
      },
    },
    { at: sale.at ?? NOW, eventId: chargeback.eventId ?? `${chargeback.id}-${chargeback.status}` },
  );
}

export function waffoSubscriptionEvent(
  eventType: "subscription.activated" | "subscription.canceled",
  sale: Omit<WaffoSale, "paymentId">,
) {
  return waffoEvent(eventType, sale.orderId, order({ ...sale, paymentId: "" }), {
    at: sale.at ?? NOW,
  });
}

type FakeOrder = {
  productId: string;
  oneTime?: boolean;
  isInTrial?: boolean;
  createdAt?: string;
  currentPeriodEnd?: string;
  discount?: { couponId: string; promotionCodeId: string } | null;
};

const text = (value: unknown) => (typeof value === "string" ? value : "");

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const refuse = (status: number, message: string) =>
  answer({ data: null, errors: [{ message, layer: "gateway" }] }, status);

/** The parts of Waffo's API this integration calls, in memory. */
export function fakeWaffoApi() {
  const state = {
    calls: [] as { path: string; body: Record<string, unknown>; headers: Headers }[],
    stores: [{ id: WAFFO_STORE, name: "Test store" }],
    environment: "test",
    products: [
      {
        id: "PROD_pro",
        name: "Pro",
        status: "active",
        billingPeriod: "monthly",
        prices: [{ currency: "USD", priceInfo: { amount: "10.00" } }],
      },
      {
        id: "PROD_life",
        name: "Lifetime",
        status: "active",
        billingPeriod: null,
        prices: [{ currency: "USD", priceInfo: { amount: "49.00" } }],
      },
    ] as WaffoProduct[],
    /** By payment id, and by order id for subscriptions. */
    orders: new Map<string, FakeOrder>(),
    webhooks: new Map<string, WaffoWebhook>(),
    coupons: new Map<string, WaffoCoupon & { request: Record<string, unknown> }>(),
    codes: new Map<string, WaffoPromotionCode>(),
    /** An HTTP status every matching call answers with. */
    fail: null as { path: string; status: number } | null,
  };
  let counter = 0;
  const next = (prefix: string) => `${prefix}_new_${(counter += 1)}`;

  const node = (found: FakeOrder) => ({
    createdAt: found.createdAt ?? null,
    discount: found.discount ?? null,
    isInTrial: found.isInTrial ?? false,
    currentPeriodEnd: found.currentPeriodEnd ?? null,
    subscriptionProduct: { id: found.productId },
    onetimeProduct: { id: found.productId },
  });

  function graphql(query: string, variables: Record<string, unknown>): Record<string, unknown> {
    const page = <T>(rows: T[]) => {
      const offset = Number(variables.offset ?? 0);
      return rows.slice(offset, offset + Number(variables.limit ?? 100));
    };
    const filter = (variables.filter ?? {}) as Record<
      string,
      { eq?: string; in?: string[] } | undefined
    >;
    if (/\bstores\(/.test(query)) return { stores: page(state.stores) };
    if (query.includes("apiKeys")) return { apiKeys: [{ environment: state.environment }] };
    if (query.includes("storeWebhooks(")) {
      return { storeWebhooks: page([...state.webhooks.values()]) };
    }
    if (query.includes("payment(id")) {
      const found = state.orders.get(text(variables.id));
      if (!found) return { payment: null };
      return {
        payment: {
          onetimeOrder: found.oneTime ? node(found) : null,
          subscriptionOrder: found.oneTime ? null : node(found),
        },
      };
    }
    if (query.includes("subscriptionOrder(id")) {
      const found = state.orders.get(text(variables.id));
      return { subscriptionOrder: found ? node(found) : null };
    }
    if (query.includes("subscriptionProducts(")) {
      return {
        subscriptionProducts: page(state.products.filter((product) => product.billingPeriod)),
      };
    }
    if (query.includes("onetimeProducts(")) {
      return { onetimeProducts: page(state.products.filter((product) => !product.billingPeriod)) };
    }
    if (query.includes("coupons(")) {
      const codes = filter.anyCode?.in;
      return {
        coupons: page(
          [...state.coupons.values()].filter(
            (coupon) =>
              !codes ||
              codes.includes(coupon.code ?? "") ||
              [...state.codes.values()].some(
                (entry) => entry.couponId === coupon.id && codes.includes(entry.code),
              ),
          ),
        ),
      };
    }
    if (query.includes("promotionCodes(")) {
      return {
        promotionCodes: [...state.codes.values()]
          .filter(
            (code) =>
              code.couponId === variables.coupon &&
              (!filter.code?.eq || code.code === filter.code.eq) &&
              (!filter.code?.in || filter.code.in.includes(code.code)) &&
              (!filter.status || code.active) &&
              (!filter.id || code.id === filter.id.eq),
          )
          .map(({ id, code, active }) => ({ id, code, status: active ? "active" : "inactive" })),
      };
    }
    throw new Error(`The fake Waffo API does not know this query: ${query}`);
  }

  function action(name: string, body: Record<string, unknown>): unknown {
    switch (name) {
      case "store/add-webhook": {
        const webhook: WaffoWebhook = {
          id: next("wh"),
          channel: text(body.channel),
          url: text(body.url),
          events: body.events as string[],
          testMode: body.testMode === true,
        };
        state.webhooks.set(webhook.id, webhook);
        return { webhook };
      }
      case "store/update-webhook": {
        const webhook = {
          ...state.webhooks.get(text(body.id))!,
          url: text(body.url),
          events: body.events as string[],
        };
        state.webhooks.set(webhook.id, webhook);
        return { webhook };
      }
      case "store/remove-webhook":
        state.webhooks.delete(text(body.id));
        return {};
      case "coupon/create-coupon": {
        const id = next("CPN");
        const coupon = {
          id,
          name: text(body.name),
          code: `OWN${counter}`,
          defaultPromotionCodeId: `PMC_default_${id}`,
          status: "active",
          discountType: "percentage",
          request: body,
        };
        state.coupons.set(id, coupon);
        return { coupon };
      }
      case "promotion-code/create-promotion-code": {
        const code = text(body.code).toUpperCase();
        if ([...state.codes.values()].some((entry) => entry.active && entry.code === code)) {
          return null;
        }
        const promotionCode = {
          id: next("PMC"),
          code,
          couponId: text(body.couponId),
          active: true,
        };
        state.codes.set(promotionCode.id, promotionCode);
        return { promotionCode };
      }
      case "promotion-code/deactivate-promotion-code": {
        const code = state.codes.get(text(body.id));
        if (code) state.codes.set(code.id, { ...code, active: false });
        return {};
      }
      default:
        throw new Error(`The fake Waffo API does not know this action: ${name}`);
    }
  }

  const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    const body = JSON.parse(text(init?.body)) as Record<string, unknown>;
    state.calls.push({ path: url.pathname, body, headers });
    if (url.origin !== "https://api.waffo.ai") throw new Error(`Unexpected call to ${url.origin}`);
    if (state.fail && url.pathname.includes(state.fail.path)) {
      return refuse(state.fail.status, "Refused");
    }
    if (headers.get("x-merchant-id") !== WAFFO_MERCHANT) return refuse(401, "Unknown merchant");
    if (url.pathname === "/v1/graphql") {
      return answer({
        data: graphql(text(body.query), (body.variables ?? {}) as Record<string, unknown>),
      });
    }
    const result = action(url.pathname.replace("/v1/actions/", ""), body);
    return result === null ? refuse(409, "This code is already in use") : answer({ data: result });
  }) as typeof fetch;

  return Object.assign(state, { fetchMock });
}
