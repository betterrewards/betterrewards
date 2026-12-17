import {
  classifyDodoEvent,
  DODO_PROVIDER,
  type DodoCustomer,
  type DodoDispute,
  type DodoMetadata,
  type DodoPayment,
  type DodoRefund,
  type DodoSubscription,
  type DodoWebhookEnvelope,
  dodoCustomerKey,
  dodoPaymentKey,
} from "@betterrewards/dodo";
import { and, desc, eq, min, ne } from "drizzle-orm";
import type { Database } from "../../../db/index";
import { billingEvents, referrals } from "../../../db/schema/index";
import type { ProviderMode } from "../../../provider-config";
import { type CanonicalBillingEvent, type CanonicalLineItem, type Refunded } from "../../canonical";
import { clickIdFromMetadata, promotionCodePartner } from "../../web/attribution";
import type { DodoClient } from "./client";

/**
 * Translates Dodo Payments webhook payloads into canonical billing events. Pure over the payload
 * plus read-only lookups (cached subscription events, the payment figures of an earlier event,
 * and one optional subscription API read for attribution). Provider docs:
 * - Events: https://docs.dodopayments.com/developer-resources/webhooks/intents/webhook-events-guide
 * - Payment payload: https://docs.dodopayments.com/developer-resources/webhooks/intents/payment
 * - Subscription payload: https://docs.dodopayments.com/developer-resources/webhooks/intents/subscription
 * - Refund payload: https://docs.dodopayments.com/developer-resources/webhooks/intents/refund
 * - Dispute payload: https://docs.dodopayments.com/developer-resources/webhooks/intents/dispute
 * - Payment payload fields (FAQ Q132): https://docs.dodopayments.com/miscellaneous/faq
 * - Renewal metadata: https://docs.dodopayments.com/integrations/datafast#subscription-payments
 * - Trials: https://docs.dodopayments.com/features/subscription#subscription-trials
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

const asFiniteNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function eventEnvironment(mode: ProviderMode): string {
  return mode === "sandbox" ? "Sandbox" : "Production";
}

function metadataClickId(metadata: DodoMetadata | null | undefined): string | null {
  return clickIdFromMetadata(metadata);
}

function customerClickId(customer: DodoCustomer | null | undefined): string | null {
  return customer ? metadataClickId(customer.metadata) : null;
}

type CachedSubscription = {
  productId: string | null;
  clickId: string | null;
  createdAt: Date | null;
};

/** The subscription details remembered from an earlier subscription webhook's outcome. */
async function cachedSubscription(
  db: Database,
  subscriptionId: string,
): Promise<CachedSubscription | null> {
  const [row] = await db
    .select({ outcome: billingEvents.outcome })
    .from(billingEvents)
    .where(
      and(
        eq(billingEvents.provider, DODO_PROVIDER),
        eq(billingEvents.originalTransactionId, subscriptionId),
      ),
    )
    .orderBy(desc(billingEvents.receivedAt))
    .limit(1);
  if (!row || !isRecord(row.outcome)) return null;
  const outcome = row.outcome;
  const productId = asString(outcome.subscriptionProductId);
  const clickId = asString(outcome.subscriptionClickId);
  const createdAt = parseDate(outcome.subscriptionCreatedAt);
  if (!productId && !clickId && !createdAt) return null;
  return { productId, clickId, createdAt };
}

function subscriptionCacheOutcome(subscription: DodoSubscription): Record<string, string> {
  const extras: Record<string, string> = {};
  const productId = asString(subscription.product_id);
  const clickId = metadataClickId(subscription.metadata) ?? customerClickId(subscription.customer);
  const createdAt = parseDate(subscription.created_at);
  if (productId) extras.subscriptionProductId = productId;
  if (clickId) extras.subscriptionClickId = clickId;
  if (createdAt) extras.subscriptionCreatedAt = createdAt.toISOString();
  return extras;
}

type PaymentFigures = { totalAmountMinor: number; taxMinor: number };

/** Figures kept in the outcome of the payment.succeeded event for partial refunds. */
async function paymentFiguresFor(db: Database, paymentId: string): Promise<PaymentFigures | null> {
  const [row] = await db
    .select({ outcome: billingEvents.outcome })
    .from(billingEvents)
    .where(
      and(
        eq(billingEvents.provider, DODO_PROVIDER),
        eq(billingEvents.transactionId, paymentId),
        eq(billingEvents.eventType, "payment.succeeded"),
      ),
    )
    .orderBy(desc(billingEvents.receivedAt))
    .limit(1);
  if (!row || !isRecord(row.outcome)) return null;
  const total = asFiniteNumber(row.outcome.totalAmountMinor);
  const tax = asFiniteNumber(row.outcome.taxMinor) ?? 0;
  if (total === null || total <= 0) return null;
  return { totalAmountMinor: total, taxMinor: Math.max(0, Math.min(tax, total)) };
}

/**
 * Splits a payment's total across the one-time cart lines. Dodo's payment object has no
 * per-line amount, only product ids and quantities, so quantities proportion the net/tax
 * amounts (and the remainder stays exact on the last line). A single line is exact.
 * // Unverified: a multi-product cart's per-line amounts are not in Dodo's payment payload
 * // (https://docs.dodopayments.com/developer-resources/webhooks/intents/payment); splitting by
 * // quantity is an approximation, conservative for single-product payments (the usual case).
 */
function buildLineItems(
  payment: DodoPayment,
  totalMinor: number,
  taxMinor: number,
  fallbackProductId: string | null,
): { productId: string | null; lineItems: CanonicalLineItem[] } {
  const cart = (payment.product_cart ?? []).filter(
    (item): item is NonNullable<typeof item> =>
      isRecord(item) && typeof item.product_id === "string",
  );
  if (cart.length === 0) {
    return {
      productId: fallbackProductId,
      lineItems: [{ productId: fallbackProductId, amountMinor: totalMinor, taxMinor }],
    };
  }
  if (cart.length === 1) {
    const productId = cart[0]?.product_id ?? fallbackProductId;
    return {
      productId,
      lineItems: [{ productId, amountMinor: totalMinor, taxMinor }],
    };
  }
  const weights = cart.map((item) => {
    const quantity = asFiniteNumber(item.quantity);
    return quantity !== null && quantity > 0 ? Math.floor(quantity) : 1;
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  let remainingAmount = totalMinor;
  let remainingTax = taxMinor;
  const lineItems: CanonicalLineItem[] = cart.map((item, index) => {
    const productId = item.product_id;
    if (index === cart.length - 1) {
      const line = { productId, amountMinor: remainingAmount, taxMinor: remainingTax };
      remainingAmount = 0;
      remainingTax = 0;
      return line;
    }
    const weight = weights[index] ?? 1;
    const amountMinor = Math.floor((totalMinor * weight) / totalWeight);
    const lineTax = Math.floor((taxMinor * weight) / totalWeight);
    remainingAmount -= amountMinor;
    remainingTax -= lineTax;
    return { productId, amountMinor, taxMinor: lineTax };
  });
  return { productId: cart[0]?.product_id ?? fallbackProductId, lineItems };
}

function paymentSubscriptionId(payment: DodoPayment): string | null {
  return asString(payment.subscription_id) ?? asString(payment.subscription_ids?.[0]);
}

function discountIdsOf(payment: DodoPayment): string[] {
  const ids = new Set<string>();
  for (const discount of payment.discounts ?? []) {
    const id = asString(discount?.discount_id);
    if (id) ids.add(id);
  }
  const legacy = asString(payment.discount_id);
  if (legacy) ids.add(legacy);
  return [...ids];
}

async function translationError(
  eventId: string,
  eventType: string,
  environment: string,
  reason: string,
): Promise<CanonicalBillingEvent[]> {
  return [
    {
      kind: "ignored",
      provider: DODO_PROVIDER,
      eventId,
      eventType,
      environment,
      reason,
    },
  ];
}

export type TranslateDodoInput = {
  event: unknown;
  /** The verified Standard Webhooks `webhook-id` header (idempotency key). */
  webhookId: string;
  mode: ProviderMode;
  db: Database;
  /** Used only for the subscription metadata fallback when a payment carries no attribution. */
  client?: DodoClient | null;
};

/** Translates one verified Dodo Payments webhook into canonical billing events. */
export async function translateDodoEvent(
  input: TranslateDodoInput,
): Promise<CanonicalBillingEvent[]> {
  const eventId = `${DODO_PROVIDER}:${input.webhookId}`;
  const environment = eventEnvironment(input.mode);
  if (!isRecord(input.event) || typeof input.event.type !== "string") {
    return translationError(eventId, "unknown", environment, "missing_event_type");
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- verified signed JSON is structural
  const envelope = input.event as DodoWebhookEnvelope;
  const eventType = envelope.type;
  const category = classifyDodoEvent(eventType);
  const occurredFallback = parseDate(envelope.timestamp) ?? new Date();

  if (category === "ignored") {
    return [
      {
        kind: "ignored",
        provider: DODO_PROVIDER,
        eventId,
        eventType,
        environment,
        reason: "unhandled_event",
      },
    ];
  }

  if (category === "subscription_context") {
    if (!isRecord(envelope.data)) {
      return translationError(eventId, eventType, environment, "missing_subscription");
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- structural payload from the provider
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- structural payload from the provider
    const subscription = envelope.data as DodoSubscription;
    const subscriptionId = asString(subscription.subscription_id);
    if (!subscriptionId) {
      return translationError(eventId, eventType, environment, "missing_subscription_id");
    }
    return [
      {
        kind: "ignored",
        provider: DODO_PROVIDER,
        eventId,
        eventType,
        environment,
        transactionId: subscriptionId,
        originalTransactionId: subscriptionId,
        reason: "subscription_context",
        extraOutcome: subscriptionCacheOutcome(subscription),
      },
    ];
  }

  if (category === "payment_succeeded") {
    if (!isRecord(envelope.data)) {
      return translationError(eventId, eventType, environment, "missing_payment");
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- structural payload from the provider
    const payment = envelope.data as DodoPayment;
    const paymentId = asString(payment.payment_id);
    if (!paymentId) {
      return translationError(eventId, eventType, environment, "missing_payment_id");
    }
    const customerId = asString(payment.customer?.customer_id);
    if (!customerId) {
      return translationError(eventId, eventType, environment, "missing_customer_id");
    }
    const customerKey = dodoCustomerKey(customerId);
    const totalMinor = Math.max(0, Math.floor(asFiniteNumber(payment.total_amount) ?? 0));
    const taxMinor = Math.max(
      0,
      Math.min(Math.floor(asFiniteNumber(payment.tax) ?? 0), totalMinor),
    );
    const currency = asString(payment.currency)?.toLowerCase() ?? "";
    const occurredAt =
      parseDate(payment.created_at) ?? parseDate(envelope.timestamp) ?? occurredFallback;
    const subscriptionId = paymentSubscriptionId(payment);
    const chargeType = asString(payment.charge_type);
    const isSubscription = Boolean(
      subscriptionId ||
      chargeType ||
      (payment.subscription_ids && payment.subscription_ids.length > 0),
    );
    const cached = subscriptionId ? await cachedSubscription(input.db, subscriptionId) : null;
    let clickId =
      metadataClickId(payment.metadata) ??
      cached?.clickId ??
      customerClickId(payment.customer) ??
      null;
    let subscriptionProductId = cached?.productId ?? null;
    let subscriptionCreatedAt = cached?.createdAt ?? null;

    // Subscription payments omit product_id (FAQ Q132) and renewals rely on the subscription's
    // metadata when a payment carries none. The subscription object may already be remembered
    // from a subscription.* webhook; otherwise read it once, only when it is needed to attribute
    // a payment that has no click and no existing referral. Docs:
    // https://docs.dodopayments.com/api-reference/subscriptions/get-subscriptions
    if (subscriptionId && !clickId) {
      const [existing] = await input.db
        .select({ id: referrals.id })
        .from(referrals)
        .where(eq(referrals.customerKey, customerKey))
        .limit(1);
      if (!existing && input.client) {
        const subscription = await input.client.getSubscription(subscriptionId);
        if (subscription) {
          clickId =
            metadataClickId(subscription.metadata) ?? customerClickId(subscription.customer);
          subscriptionProductId = subscriptionProductId ?? asString(subscription.product_id);
          subscriptionCreatedAt = subscriptionCreatedAt ?? parseDate(subscription.created_at);
        }
      }
    }

    const explicitProduct = asString(payment.product_id);
    const fallbackProductId = explicitProduct ?? subscriptionProductId ?? null;
    const { productId, lineItems } = buildLineItems(
      payment,
      totalMinor,
      taxMinor,
      fallbackProductId,
    );
    const discountIds = discountIdsOf(payment);
    const promotionCodePartnerId =
      discountIds.length > 0 ? await promotionCodePartner(input.db, discountIds) : null;

    let purchasedAt = occurredAt;
    if (isSubscription && subscriptionId) {
      const isRenewalLike =
        chargeType === "renewal" || chargeType === "plan_change" || chargeType === "on_demand";
      if (isRenewalLike) {
        if (subscriptionCreatedAt && subscriptionCreatedAt.getTime() <= occurredAt.getTime()) {
          purchasedAt = subscriptionCreatedAt;
        } else {
          const [first] = await input.db
            .select({ at: min(billingEvents.providerCreatedAt) })
            .from(billingEvents)
            .where(
              and(
                eq(billingEvents.provider, DODO_PROVIDER),
                eq(billingEvents.originalTransactionId, subscriptionId),
                eq(billingEvents.eventType, "payment.succeeded"),
                ne(billingEvents.status, "ignored"),
              ),
            );
          if (first?.at && first.at.getTime() < occurredAt.getTime()) purchasedAt = first.at;
        }
      }
    }

    const servicePeriod =
      payment.service_periods?.find(
        (period) => subscriptionId && period.subscription_id === subscriptionId,
      ) ??
      payment.service_periods?.[0] ??
      null;
    const subscriptionExpiresAt = parseDate(servicePeriod?.ends_at);

    return [
      {
        kind: "transaction.succeeded",
        provider: DODO_PROVIDER,
        eventId,
        eventType,
        environment,
        transactionId: paymentId,
        originalTransactionId: subscriptionId ?? paymentId,
        customerKey,
        candidateCustomerKeys: [customerKey],
        paymentKey: dodoPaymentKey(paymentId),
        productId: productId ?? "dodo_product",
        amountMinor: totalMinor,
        taxMinor,
        currency,
        occurredAt,
        lineItems,
        purchasedAt,
        isOneTime: !isSubscription,
        subscriptionExpiresAt,
        attribution: {
          clickId,
          promotionCodePartnerId,
          customerEmail: asString(payment.customer?.email),
        },
        extraOutcome: {
          totalAmountMinor: totalMinor,
          taxMinor,
          ...(subscriptionId ? { subscriptionId } : {}),
          ...(productId ? { productId } : {}),
          ...(chargeType ? { chargeType } : {}),
        },
      },
    ];
  }

  if (category === "refund_succeeded") {
    if (!isRecord(envelope.data)) {
      return translationError(eventId, eventType, environment, "missing_refund");
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- structural payload from the provider
    const refund = envelope.data as DodoRefund;
    const refundId = asString(refund.refund_id);
    const paymentId = asString(refund.payment_id);
    if (!refundId || !paymentId) {
      return translationError(eventId, eventType, environment, "missing_refund_ids");
    }
    const figures = await paymentFiguresFor(input.db, paymentId);
    const amountMinor = Math.max(0, Math.floor(asFiniteNumber(refund.amount) ?? 0));
    const grossTotal = figures?.totalAmountMinor ?? null;
    const netTotal =
      figures !== null ? Math.max(0, figures.totalAmountMinor - figures.taxMinor) : null;
    const isFull =
      refund.is_partial === false ||
      refund.amount == null ||
      (grossTotal !== null && amountMinor >= grossTotal);
    let refunded: Refunded | undefined;
    if (!isFull) {
      // Unverified: refund.amount is treated as tax-inclusive (Create Refund items default to
      // tax inclusive) and scaled to the commission's net base by the payment's tax ratio.
      if (grossTotal !== null && netTotal !== null && grossTotal > 0) {
        const netRefund = Math.max(
          0,
          Math.min(netTotal, Math.round((amountMinor * netTotal) / grossTotal)),
        );
        refunded = { amountMinor: netRefund, ofMinor: netTotal, incremental: true };
      } else {
        refunded = { amountMinor, incremental: true };
      }
    }
    return [
      {
        kind: "transaction.refunded",
        provider: DODO_PROVIDER,
        eventId,
        eventType,
        environment,
        transactionId: refundId,
        paymentKey: dodoPaymentKey(paymentId),
        reason: "refund",
        ...(refunded ? { refunded } : {}),
        extraOutcome: {
          refundId,
          paymentId,
          ...(figures ? { totalAmountMinor: figures.totalAmountMinor } : {}),
        },
      },
    ];
  }

  if (category === "refund_failed") {
    if (!isRecord(envelope.data)) {
      return translationError(eventId, eventType, environment, "missing_refund");
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- structural payload from the provider
    const refund = envelope.data as DodoRefund;
    const refundId = asString(refund.refund_id);
    const paymentId = asString(refund.payment_id);
    if (!refundId || !paymentId) {
      return translationError(eventId, eventType, environment, "missing_refund_ids");
    }
    return [
      {
        kind: "transaction.refund_reversed",
        provider: DODO_PROVIDER,
        eventId,
        eventType,
        environment,
        transactionId: refundId,
        paymentKey: dodoPaymentKey(paymentId),
        match: { transactionId: refundId },
      },
    ];
  }

  if (category === "dispute_opened") {
    if (!isRecord(envelope.data)) {
      return translationError(eventId, eventType, environment, "missing_dispute");
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- structural payload from the provider
    const dispute = envelope.data as DodoDispute;
    const disputeId = asString(dispute.dispute_id);
    const paymentId = asString(dispute.payment_id);
    if (!disputeId || !paymentId) {
      return translationError(eventId, eventType, environment, "missing_dispute_ids");
    }
    const occurredAt =
      parseDate(dispute.created_at) ?? parseDate(envelope.timestamp) ?? occurredFallback;
    // Unverified: Dodo returns the dispute amount as a decimal string without documenting its
    // minor/major unit, so the disputed payment is reversed in full (reversible; won restores).
    return [
      {
        kind: "transaction.refunded",
        provider: DODO_PROVIDER,
        eventId,
        eventType,
        environment,
        transactionId: disputeId,
        paymentKey: dodoPaymentKey(paymentId),
        reason: "dispute",
        // A dispute can still be won, so record a reversal instead of voiding the earning.
        reversible: true,
        extraOutcome: { disputeId, paymentId, occurredAt: occurredAt.toISOString() },
      },
    ];
  }

  if (category === "dispute_won") {
    if (!isRecord(envelope.data)) {
      return translationError(eventId, eventType, environment, "missing_dispute");
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- structural payload from the provider
    const dispute = envelope.data as DodoDispute;
    const disputeId = asString(dispute.dispute_id);
    const paymentId = asString(dispute.payment_id);
    if (!disputeId || !paymentId) {
      return translationError(eventId, eventType, environment, "missing_dispute_ids");
    }
    return [
      {
        kind: "transaction.refund_reversed",
        provider: DODO_PROVIDER,
        eventId,
        eventType,
        environment,
        transactionId: disputeId,
        paymentKey: dodoPaymentKey(paymentId),
        match: { transactionId: disputeId },
      },
    ];
  }

  if (!isRecord(envelope.data)) {
    return translationError(eventId, eventType, environment, "missing_subscription");
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- structural payload from the provider
  const subscription = envelope.data as DodoSubscription;
  const subscriptionId = asString(subscription.subscription_id);
  const customerId = asString(subscription.customer?.customer_id);
  if (!subscriptionId || !customerId) {
    return translationError(eventId, eventType, environment, "missing_subscription_ids");
  }
  const customerKey = dodoCustomerKey(customerId);

  if (category === "subscription_plan_changed") {
    // The customer key is stable across Dodo plan changes; carrying the same key keeps the
    // referral while the charged plan-change payment earns on what it actually charged.
    const expiresAt = parseDate(subscription.expires_at);
    return [
      {
        kind: "subscription.product_changed",
        provider: DODO_PROVIDER,
        eventId,
        eventType,
        environment,
        transactionId: subscriptionId,
        originalTransactionId: subscriptionId,
        fromCustomerKeys: [customerKey],
        toCustomerKey: customerKey,
        ...(expiresAt ? { subscriptionExpiresAt: expiresAt } : {}),
        extraOutcome: subscriptionCacheOutcome(subscription),
      },
    ];
  }

  // subscription.cancelled / subscription.expired end the referral.
  const endedAt =
    parseDate(subscription.cancelled_at) ??
    parseDate(subscription.expires_at) ??
    parseDate(envelope.timestamp) ??
    occurredFallback;
  return [
    {
      kind: "subscription.expired",
      provider: DODO_PROVIDER,
      eventId,
      eventType,
      environment,
      transactionId: subscriptionId,
      originalTransactionId: subscriptionId,
      candidateCustomerKeys: [customerKey],
      endedAt,
    },
  ];
}
