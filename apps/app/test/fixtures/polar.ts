import type {
  PolarDispute,
  PolarOrder,
  PolarOrderSubscription,
  PolarRefund,
  PolarSubscription,
  PolarWebhookEnvelope,
} from "@betterrewards/polar";
import type {
  PolarProduct,
  PolarWebhookEndpoint,
  PolarDiscount,
} from "~/server/billing/providers/polar/client";

// Structural Polar fixtures matching the documented webhook payloads:
// - Order: https://polar.sh/docs/api-reference/2026-10/order_paid
// - Refund: https://polar.sh/docs/api-reference/2026-10/refund_created
// - Dispute: https://polar.sh/docs/api-reference/2026-10/dispute_created
// - Subscription: https://polar.sh/docs/api-reference/2026-10/subscription_updated

export const POLAR_NOW = new Date("2026-06-10T08:00:00.000Z");
export const POLAR_WEBHOOK_SECRET = `whsec_${Buffer.alloc(32, 11).toString("base64")}`;
// Split so secret scanners skip the fake key.
export const POLAR_LEGACY_WEBHOOK_SECRET = [
  "whsec",
  "legacy",
  "polar",
  "e2e",
  "secret",
  "0123456789",
].join("_");

export function polarWebhook<T>(
  type: string,
  data: T,
  timestamp: Date = POLAR_NOW,
): PolarWebhookEnvelope<T> {
  return {
    type,
    timestamp: timestamp.toISOString(),
    api_version: "2026-10",
    data,
  };
}

export function polarCustomer(
  overrides: Partial<NonNullable<PolarOrder["customer"]>> = {},
): NonNullable<PolarOrder["customer"]> {
  return {
    id: "cus_polar_1",
    external_id: null,
    email: "buyer@example.com",
    name: "Buyer",
    metadata: {},
    ...overrides,
  };
}

export function polarProductPayload(overrides: Partial<PolarProduct> = {}): PolarProduct {
  return {
    id: "prod_polar_pro",
    name: "Polar Pro",
    is_archived: false,
    visibility: "public",
    recurring_interval: "month",
    recurring_interval_count: 1,
    prices: [
      {
        id: "price_polar_pro_monthly",
        amount_type: "fixed",
        price_amount: 2000,
        price_currency: "usd",
        is_archived: false,
        product_id: "prod_polar_pro",
      },
    ],
    ...overrides,
  };
}

export function polarOrder(overrides: Partial<PolarOrder> = {}): PolarOrder {
  const subtotal = overrides.subtotal_amount ?? 5000;
  const discountAmount = overrides.discount_amount ?? 0;
  const net = overrides.net_amount ?? subtotal - discountAmount;
  const tax = overrides.tax_amount ?? 0;
  const total = overrides.total_amount ?? net + tax;
  const customerId = overrides.customer_id ?? overrides.customer?.id ?? "cus_polar_1";
  const productId = overrides.product_id ?? overrides.product?.id ?? "prod_polar_pro";
  const customer = polarCustomer({ id: customerId, ...overrides.customer });
  const product = {
    id: productId,
    name: productId,
    is_archived: false,
    ...overrides.product,
  };
  const subscription: PolarOrderSubscription | null = overrides.subscription ?? null;
  const subscriptionId = overrides.subscription_id ?? subscription?.id ?? null;
  const discountSummary = overrides.discount ?? null;
  const discountId = overrides.discount_id ?? discountSummary?.id ?? null;
  return {
    id: "ord_polar_1",
    created_at: POLAR_NOW.toISOString(),
    status: "paid",
    paid: true,
    subtotal_amount: subtotal,
    discount_amount: discountAmount,
    net_amount: net,
    tax_amount: tax,
    total_amount: total,
    applied_balance_amount: 0,
    due_amount: 0,
    refunded_amount: 0,
    refunded_tax_amount: 0,
    currency: "usd",
    billing_reason: "purchase",
    customer_id: customerId,
    product_id: productId,
    discount_id: discountId,
    subscription_id: subscriptionId,
    checkout_id: "chk_polar_1",
    metadata: {},
    customer,
    product,
    discount: discountSummary,
    subscription,
    items: overrides.items ?? [
      {
        id: "item_1",
        label: product.name,
        amount: subtotal,
        tax_amount: tax,
        proration: false,
        product_price_id: "price_polar_pro_monthly",
      },
    ],
    description: product.name,
    refundable_amount: net,
    refundable_tax_amount: tax,
    ...overrides,
  };
}

export function polarSubscription(overrides: Partial<PolarSubscription> = {}): PolarSubscription {
  const customerId = overrides.customer_id ?? overrides.customer?.id ?? "cus_polar_1";
  const customer = polarCustomer({ id: customerId, ...overrides.customer });
  return {
    id: "sub_polar_1",
    created_at: POLAR_NOW.toISOString(),
    status: "active",
    started_at: POLAR_NOW.toISOString(),
    current_period_start: POLAR_NOW.toISOString(),
    current_period_end: new Date(POLAR_NOW.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    trial_start: null,
    trial_end: null,
    cancel_at_period_end: false,
    canceled_at: null,
    ends_at: null,
    ended_at: null,
    customer_id: customerId,
    product_id: "prod_polar_pro",
    discount_id: null,
    metadata: {},
    customer,
    ...overrides,
  };
}

export function polarRefund(overrides: Partial<PolarRefund> = {}): PolarRefund {
  return {
    id: "ref_polar_1",
    created_at: POLAR_NOW.toISOString(),
    status: "succeeded",
    reason: "customer_request",
    amount: 5000,
    tax_amount: 0,
    currency: "usd",
    order_id: "ord_polar_1",
    subscription_id: null,
    customer_id: "cus_polar_1",
    ...overrides,
  };
}

export function polarDispute(overrides: Partial<PolarDispute> = {}): PolarDispute {
  return {
    id: "dp_polar_1",
    created_at: POLAR_NOW.toISOString(),
    status: "needs_response",
    resolved: false,
    closed: false,
    amount: 5000,
    tax_amount: 0,
    currency: "usd",
    order_id: "ord_polar_1",
    payment_id: "pay_polar_1",
    reason: "fraudulent",
    customer: polarCustomer(),
    ...overrides,
  };
}

export function polarEndpointPayload(
  overrides: Partial<PolarWebhookEndpoint> = {},
): PolarWebhookEndpoint {
  return {
    id: "ep_polar_1",
    url: "https://rewards.example.com/api/webhooks/billing/polar",
    secret: `whsec_${Buffer.alloc(32, 13).toString("base64")}`,
    format: "raw",
    api_version: "2026-10",
    events: [
      "order.paid",
      "refund.created",
      "refund.updated",
      "dispute.created",
      "dispute.updated",
      "subscription.updated",
      "subscription.revoked",
    ],
    enabled: true,
    uses_standard_webhook_signature: true,
    ...overrides,
  };
}

export function polarDiscountPayload(overrides: Partial<PolarDiscount> = {}): PolarDiscount {
  return {
    id: "disc_polar_1",
    name: "Partner launch",
    code: "PARTNER20",
    type: "percentage",
    basis_points: 2000,
    duration: "once",
    duration_in_months: null,
    starts_at: null,
    ends_at: null,
    max_redemptions: null,
    max_redemptions_per_customer: null,
    redemptions_count: 0,
    products: [],
    metadata: {},
    ...overrides,
  };
}
