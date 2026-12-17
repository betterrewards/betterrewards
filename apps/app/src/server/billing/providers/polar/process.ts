import {
  classifyPolarEvent,
  polarCustomerKey,
  polarPaymentKey,
  verifyPolarWebhook,
  type PolarDispute,
  type PolarOrder,
  type PolarOrderItem,
  type PolarRefund,
  type PolarSubscription,
} from "@betterrewards/polar";
import { parseClickId } from "@betterrewards/core";
import type { Database } from "../../../db/index";
import type { JobSender } from "../../../queue";
import type { CanonicalBillingEvent, CanonicalLineItem } from "../../canonical";
import { clickIdFromMetadata, promotionCodePartner } from "../../web/attribution";
import { ingestWebBillingWebhook } from "../../web/ingest";
import { polarCredentials } from "./config";
import type { PolarEnv } from "./env";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time) : null;
}

function integer(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function isOrderItem(value: unknown): value is PolarOrderItem {
  return (
    isRecord(value) &&
    typeof value.amount === "number" &&
    Number.isFinite(value.amount) &&
    value.amount !== 0
  );
}

/**
 * The click id on a Polar order or subscription: under our key when the server created the
 * checkout, or as `reference_id`, which a Checkout Link copies from its URL into the checkout's
 * metadata (the snippet adds it): https://polar.sh/docs/features/checkout/links
 */
function polarClickId(metadata: unknown): string | null {
  return (
    clickIdFromMetadata(metadata) ??
    (isRecord(metadata) ? parseClickId(metadata.reference_id) : null)
  );
}
/** Verified webhook payload; each translator checks the fields it relies on. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- typed per event, checked by its translator
function providerPayload<T>(data: Record<string, unknown>): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- signed provider payload validated per field
  return data as unknown as T;
}

/**
 * Splits `total` across weights proportionally; the last non-zero weight absorbs rounding so
 * the shares always sum to `total`. Signed weights keep credit lines negative.
 */
function allocate(total: number, weights: readonly number[]): number[] {
  const shares = weights.map(() => 0);
  if (weights.length === 0 || total === 0) return shares;
  let lastWeighted = -1;
  let weightSum = 0;
  for (let index = 0; index < weights.length; index += 1) {
    const weight = weights[index] ?? 0;
    if (weight !== 0) lastWeighted = index;
    weightSum += weight;
  }
  if (weightSum === 0 || lastWeighted === -1) {
    shares[weights.length - 1] = total;
    return shares;
  }
  let allocated = 0;
  for (let index = 0; index < weights.length; index += 1) {
    if (index === lastWeighted) continue;
    const weight = weights[index] ?? 0;
    const share = Math.round((total * weight) / weightSum);
    shares[index] = share;
    allocated += share;
  }
  shares[lastWeighted] = total - allocated;
  return shares;
}

/**
 * Splits an order's net (after discount, without tax) and tax across its line items. Polar
 * order items are before discounts and taxes; the order totals are authoritative, so the line
 * shares always add up to `net_amount` (commission base) and `tax_amount`.
 */
function orderLineItems(
  order: PolarOrder,
  totals: { discount: number; net: number; tax: number },
): CanonicalLineItem[] | undefined {
  const items = (order.items ?? []).filter(isOrderItem);
  if (items.length === 0) return undefined;
  const productId = order.product_id ?? order.product?.id ?? null;
  const positiveWeights = items.map((item) => Math.max(0, item.amount));
  const discountShares = allocate(totals.discount, positiveWeights);
  const bases = items.map((item, index) => item.amount - (discountShares[index] ?? 0));
  const netShares = allocate(totals.net, bases);
  // Taxes are non-negative for refunded/paid orders; credits are handled by net shares.
  const taxShares = allocate(Math.max(0, totals.tax), bases);
  return items.map((_, index) => {
    const net = netShares[index] ?? 0;
    const tax = Math.max(0, taxShares[index] ?? 0);
    return {
      productId,
      amountMinor: net + tax,
      taxMinor: tax,
    };
  });
}

function baseEvent(type: string, eventId: string, environment: string) {
  return {
    provider: "polar" as const,
    eventId,
    eventType: type,
    environment,
  };
}

async function translateOrderPaid(input: {
  order: PolarOrder;
  eventId: string;
  type: string;
  environment: string;
  occurredAt: Date;
  db: Database;
}): Promise<CanonicalBillingEvent> {
  const { order, eventId, type, environment, occurredAt } = input;
  const ignored = (reason: string): CanonicalBillingEvent => ({
    kind: "ignored",
    ...baseEvent(type, eventId, environment),
    transactionId: order.id ?? null,
    reason,
  });
  if (typeof order.id !== "string" || typeof order.customer_id !== "string") {
    return ignored("invalid_payload");
  }
  if (order.paid !== true || (order.status !== undefined && order.status !== "paid")) {
    return ignored("order_not_paid");
  }
  const currency = typeof order.currency === "string" ? order.currency.toLowerCase() : "";
  const subtotal = integer(order.subtotal_amount) ?? 0;
  const discount = clamp(integer(order.discount_amount) ?? 0, 0, Math.max(0, subtotal));
  const net = integer(order.net_amount) ?? Math.max(0, subtotal - discount);
  const tax = Math.max(0, integer(order.tax_amount) ?? 0);
  const total = integer(order.total_amount) ?? net + tax;
  const amountMinor = Math.max(0, total);
  const taxMinor = Math.min(tax, amountMinor);

  const subscription = order.subscription ?? null;
  const subscriptionId =
    typeof order.subscription_id === "string" && order.subscription_id
      ? order.subscription_id
      : (subscription?.id ?? null);
  const customerKey = polarCustomerKey(order.customer_id);
  const externalId =
    typeof order.customer?.external_id === "string" ? order.customer.external_id.trim() : "";
  const candidateCustomerKeys = [
    customerKey,
    ...(externalId ? [polarCustomerKey(externalId)] : []),
  ];

  const billingReason = typeof order.billing_reason === "string" ? order.billing_reason : null;
  const isRenewal =
    subscriptionId !== null &&
    (billingReason === "subscription_cycle" ||
      billingReason === "subscription_update" ||
      billingReason === "subscription_meter_cycle");
  const purchasedAt =
    isRenewal && subscription
      ? (parseDate(subscription.started_at) ?? parseDate(subscription.created_at) ?? occurredAt)
      : occurredAt;
  const subscriptionExpiresAt = subscription
    ? (parseDate(subscription.current_period_end) ??
      parseDate(subscription.ends_at) ??
      parseDate(subscription.trial_end) ??
      null)
    : null;

  // The checkout's metadata is copied to the order and subscription; customer metadata is the
  // last fallback for checkouts whose session did not carry the click.
  const clickId =
    polarClickId(order.metadata) ??
    polarClickId(subscription?.metadata) ??
    clickIdFromMetadata(order.customer?.metadata);
  const promotionCodePartnerId = await promotionCodePartner(
    input.db,
    [order.discount_id, order.discount?.id].filter(
      (id): id is string => typeof id === "string" && id.length > 0,
    ),
  );
  const customerEmail =
    typeof order.customer?.email === "string" ? order.customer.email.trim() || null : null;
  const lineItems = orderLineItems(order, { discount, net, tax });

  return {
    kind: "transaction.succeeded",
    ...baseEvent(type, eventId, environment),
    transactionId: order.id,
    originalTransactionId: subscriptionId ?? order.id,
    customerKey,
    candidateCustomerKeys,
    paymentKey: polarPaymentKey(order.id),
    productId:
      typeof order.product_id === "string" && order.product_id
        ? order.product_id
        : (order.product?.id ?? "polar_product"),
    amountMinor,
    taxMinor,
    currency,
    occurredAt,
    purchasedAt,
    isOneTime: subscriptionId === null,
    subscriptionExpiresAt,
    ...(lineItems ? { lineItems } : {}),
    attribution: { clickId, promotionCodePartnerId, customerEmail },
    extraOutcome: {
      billingReason,
      orderStatus: order.status ?? null,
    },
  };
}

function translateRefund(input: {
  refund: PolarRefund;
  eventId: string;
  type: string;
  environment: string;
  occurredAt: Date;
}): CanonicalBillingEvent {
  const { refund, eventId, type, environment, occurredAt } = input;
  const base = {
    ...baseEvent(type, eventId, environment),
    transactionId: refund.id ?? null,
    originalTransactionId: refund.subscription_id ?? null,
  };
  if (typeof refund.id !== "string" || typeof refund.order_id !== "string") {
    return { kind: "ignored", ...base, reason: "invalid_payload" };
  }
  const amountMinor = Math.max(0, integer(refund.amount) ?? 0);
  if (refund.status === "succeeded") {
    return {
      kind: "transaction.refunded",
      ...base,
      paymentKey: polarPaymentKey(refund.order_id),
      reason: "refund",
      refunded: { amountMinor, incremental: true },
      extraOutcome: { refundId: refund.id, refundStatus: refund.status, occurredAt },
    };
  }
  if (refund.status === "failed" || refund.status === "canceled") {
    return {
      kind: "transaction.refund_reversed",
      ...base,
      paymentKey: polarPaymentKey(refund.order_id),
      match: { transactionId: refund.id },
      extraOutcome: { refundId: refund.id, refundStatus: refund.status },
    };
  }
  return {
    kind: "ignored",
    ...base,
    reason: "refund_pending",
    extraOutcome: { refundId: refund.id, refundStatus: refund.status ?? null },
  };
}

function translateDispute(input: {
  dispute: PolarDispute;
  eventId: string;
  type: string;
  environment: string;
}): CanonicalBillingEvent {
  const { dispute, eventId, type, environment } = input;
  const base = {
    ...baseEvent(type, eventId, environment),
    transactionId: dispute.id ?? null,
    originalTransactionId: null,
  };
  if (
    typeof dispute.id !== "string" ||
    typeof dispute.order_id !== "string" ||
    typeof dispute.status !== "string"
  ) {
    return { kind: "ignored", ...base, reason: "invalid_payload" };
  }
  const status = dispute.status;
  if (status === "needs_response" || status === "under_review") {
    return {
      kind: "transaction.refunded",
      ...base,
      paymentKey: polarPaymentKey(dispute.order_id),
      reason: "dispute",
      refunded: { amountMinor: Math.max(0, integer(dispute.amount) ?? 0) },
      reversible: true,
      extraOutcome: { disputeId: dispute.id, disputeStatus: status },
    };
  }
  if (status === "won") {
    return {
      kind: "transaction.refund_reversed",
      ...base,
      paymentKey: polarPaymentKey(dispute.order_id),
      match: { transactionId: dispute.id },
      extraOutcome: { disputeId: dispute.id, disputeStatus: status },
    };
  }
  if (status === "lost") {
    return {
      kind: "ignored",
      ...base,
      reason: "dispute_lost",
      extraOutcome: { disputeId: dispute.id, disputeStatus: status },
    };
  }
  // `early_warning` and `prevented` are not chargebacks (a prevented dispute arrives as a refund).
  return {
    kind: "ignored",
    ...base,
    reason: "dispute_not_opened",
    extraOutcome: { disputeId: dispute.id, disputeStatus: status },
  };
}

function translateSubscriptionUpdated(input: {
  subscription: PolarSubscription;
  eventId: string;
  type: string;
  environment: string;
}): CanonicalBillingEvent {
  const { subscription, eventId, type, environment } = input;
  const base = {
    ...baseEvent(type, eventId, environment),
    transactionId: subscription.id ?? null,
    originalTransactionId: subscription.id ?? null,
  };
  const customerId =
    typeof subscription.customer_id === "string" && subscription.customer_id
      ? subscription.customer_id
      : (subscription.customer?.id ?? null);
  if (typeof subscription.id !== "string" || !customerId) {
    return { kind: "ignored", ...base, reason: "invalid_payload" };
  }
  const customerKey = polarCustomerKey(customerId);
  const externalId =
    typeof subscription.customer?.external_id === "string"
      ? subscription.customer.external_id.trim()
      : "";
  return {
    kind: "subscription.product_changed",
    ...base,
    fromCustomerKeys: [customerKey, ...(externalId ? [polarCustomerKey(externalId)] : [])],
    toCustomerKey: customerKey,
    subscriptionExpiresAt:
      parseDate(subscription.current_period_end) ??
      parseDate(subscription.ends_at) ??
      parseDate(subscription.trial_end) ??
      null,
    extraOutcome: {
      productId: subscription.product_id ?? null,
      subscriptionStatus: subscription.status ?? null,
    },
  };
}

function translateSubscriptionRevoked(input: {
  subscription: PolarSubscription;
  eventId: string;
  type: string;
  environment: string;
  occurredAt: Date;
}): CanonicalBillingEvent {
  const { subscription, eventId, type, environment, occurredAt } = input;
  const base = {
    ...baseEvent(type, eventId, environment),
    transactionId: subscription.id ?? null,
    originalTransactionId: subscription.id ?? null,
  };
  const customerId =
    typeof subscription.customer_id === "string" && subscription.customer_id
      ? subscription.customer_id
      : (subscription.customer?.id ?? null);
  if (typeof subscription.id !== "string" || !customerId) {
    return { kind: "ignored", ...base, reason: "invalid_payload" };
  }
  const customerKey = polarCustomerKey(customerId);
  const externalId =
    typeof subscription.customer?.external_id === "string"
      ? subscription.customer.external_id.trim()
      : "";
  return {
    kind: "subscription.expired",
    ...base,
    candidateCustomerKeys: [customerKey, ...(externalId ? [polarCustomerKey(externalId)] : [])],
    endedAt: parseDate(subscription.ended_at) ?? parseDate(subscription.ends_at) ?? occurredAt,
    extraOutcome: { subscriptionStatus: subscription.status ?? null },
  };
}

/** Translates one verified Polar webhook payload into canonical billing events. */
export async function translatePolarWebhookEvent(input: {
  rawEvent: unknown;
  webhookId: unknown;
  environment: string;
  db: Database;
  now: Date;
}): Promise<CanonicalBillingEvent[]> {
  const webhookId = input.webhookId;
  if (typeof webhookId !== "string" || webhookId.length === 0) {
    throw new Error("Polar webhook delivery has no webhook-id");
  }
  const eventId = `polar:${webhookId}`;
  if (!isRecord(input.rawEvent)) {
    return [
      {
        kind: "ignored",
        provider: "polar",
        eventId,
        eventType: "unknown",
        environment: input.environment,
        reason: "invalid_payload",
      },
    ];
  }
  const type =
    typeof input.rawEvent.type === "string" && input.rawEvent.type.length > 0
      ? input.rawEvent.type
      : "unknown";
  const occurredAt = parseDate(input.rawEvent.timestamp) ?? input.now;
  const data = input.rawEvent.data;
  const kind = classifyPolarEvent(type);
  const ignored = (reason: string): CanonicalBillingEvent[] => [
    {
      kind: "ignored",
      provider: "polar",
      eventId,
      eventType: type,
      environment: input.environment,
      reason,
    },
  ];

  if (kind === "ignored") return ignored("event_not_handled");
  if (!isRecord(data)) return ignored("invalid_payload");

  if (kind === "order_paid") {
    return [
      await translateOrderPaid({
        order: providerPayload<PolarOrder>(data),
        eventId,
        type,
        environment: input.environment,
        occurredAt,
        db: input.db,
      }),
    ];
  }
  if (kind === "refund") {
    return [
      translateRefund({
        refund: providerPayload<PolarRefund>(data),
        eventId,
        type,
        environment: input.environment,
        occurredAt,
      }),
    ];
  }
  if (kind === "dispute") {
    return [
      translateDispute({
        dispute: providerPayload<PolarDispute>(data),
        eventId,
        type,
        environment: input.environment,
      }),
    ];
  }
  if (kind === "subscription_updated") {
    return [
      translateSubscriptionUpdated({
        subscription: providerPayload<PolarSubscription>(data),
        eventId,
        type,
        environment: input.environment,
      }),
    ];
  }
  return [
    translateSubscriptionRevoked({
      subscription: providerPayload<PolarSubscription>(data),
      eventId,
      type,
      environment: input.environment,
      occurredAt,
    }),
  ];
}

/** Inbound webhook handler for Polar (`POST /api/webhooks/billing/polar`). */
export async function ingestPolarWebhook(input: {
  request: Request;
  db: Database;
  env: PolarEnv;
  jobs: JobSender;
  now?: () => Date;
}): Promise<Response> {
  const credentials = await polarCredentials.read(input.db, input.env);
  const now = input.now ?? (() => new Date());
  const environment = credentials.mode === "live" ? "Production" : "Sandbox";
  return ingestWebBillingWebhook({
    request: input.request,
    provider: "polar",
    secret: credentials.webhookSecret,
    verify: ({ headers, body, secret, now: verifyNow }) =>
      verifyPolarWebhook({ headers, body, secret, now: verifyNow }),
    translate: (rawEvent, verified) =>
      translatePolarWebhookEvent({
        rawEvent,
        webhookId: verified,
        environment,
        db: input.db,
        now: now(),
      }),
    db: input.db,
    jobs: input.jobs,
    env: input.env,
    now,
  });
}
