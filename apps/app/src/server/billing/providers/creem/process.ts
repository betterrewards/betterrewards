import {
  classifyCreemEventType,
  CREEM_PROVIDER,
  creemCustomerKey,
  creemEnvironment,
  creemEventKey,
  creemNetPaidMinor,
  creemNetReversalMinor,
  creemPaymentKey,
  creemTrialPaymentKey,
  verifyCreemWebhookSignature,
  type CreemCheckout,
  type CreemDispute,
  type CreemMetadata,
  type CreemOrder,
  type CreemProduct,
  type CreemRefund,
  type CreemSubscription,
  type CreemTransaction,
  type CreemWebhookEvent,
} from "@betterrewards/creem";
import type { Database } from "../../../db/index";
import type { JobSender } from "../../../queue";
import { type CanonicalBillingEvent } from "../../canonical";
import { clickIdFromMetadata, promotionCodePartner } from "../../web/attribution";
import { ingestWebBillingWebhook } from "../../web/ingest";
import { createCreemClient, type CreemMode } from "./client";
import { creemCredentials, creemEffectiveMode } from "./config";
import type { CreemEnv } from "./env";

export type CreemTranslateDeps = {
  db: Database;
  mode: CreemMode;
  now: Date;
  /** Best-effort customer lookup when an event's embedded customer has no email. */
  customerEmail?: (customerId: string) => Promise<string | null>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseDate(value: unknown, fallback: Date): Date {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return fallback;
}

function occurredAtOf(event: Partial<CreemWebhookEvent>, fallback: Date): Date {
  return parseDate(event.created_at, fallback);
}

function metadataOf(value: unknown): CreemMetadata {
  return isRecord(value) ? value : null;
}

function customerOf(value: unknown): {
  id: string | null;
  email: string | null;
  metadata: CreemMetadata;
} {
  if (typeof value === "string") return { id: text(value), email: null, metadata: null };
  if (isRecord(value)) {
    return {
      id: text(value.id),
      email: text(value.email),
      metadata: metadataOf(value.metadata),
    };
  }
  return { id: null, email: null, metadata: null };
}

function productIdOf(value: unknown): string | null {
  if (typeof value === "string") return text(value);
  if (isRecord(value)) return text(value.id);
  return null;
}

function productOf(value: unknown): CreemProduct | null {
  return isRecord(value) ? value : null;
}

function subscriptionOf(value: unknown): CreemSubscription | null {
  return isRecord(value) ? value : null;
}

function subscriptionIdOf(value: unknown): string | null {
  if (typeof value === "string") return text(value);
  if (isRecord(value)) return text(value.id);
  return null;
}

function discountIdsOf(...discounts: unknown[]): string[] {
  const ids: string[] = [];
  for (const discount of discounts) {
    if (!isRecord(discount)) continue;
    const id = text(discount.id);
    if (id) ids.push(id);
  }
  return ids;
}

function modeOf(...objects: unknown[]): string | null {
  for (const object of objects) {
    if (isRecord(object)) {
      const mode = text(object.mode);
      if (mode) return mode;
    }
  }
  return null;
}

async function resolveCustomerEmail(
  deps: CreemTranslateDeps,
  customer: { id: string | null; email: string | null },
): Promise<string | null> {
  if (customer.email) return customer.email;
  if (!customer.id || !deps.customerEmail) return null;
  try {
    return await deps.customerEmail(customer.id);
  } catch {
    // Self-referral blocking is best effort; a customer read failure must not fail the event.
    return null;
  }
}

async function attributionFor(input: {
  db: Database;
  metadata: readonly CreemMetadata[];
  discountIds: readonly string[];
  customer: { id: string | null; email: string | null };
  deps: CreemTranslateDeps;
}) {
  const clickId =
    input.metadata.map((metadata) => clickIdFromMetadata(metadata)).find(Boolean) ?? null;
  const promotionCodePartnerId =
    input.discountIds.length > 0 ? await promotionCodePartner(input.db, input.discountIds) : null;
  const customerEmail = await resolveCustomerEmail(input.deps, input.customer);
  return { clickId, promotionCodePartnerId, customerEmail };
}

function ignored(
  eventId: string,
  eventType: string,
  environment: string,
  reason: string,
  extra: {
    transactionId?: string | null;
    originalTransactionId?: string | null;
    extraOutcome?: Record<string, unknown>;
  } = {},
): CanonicalBillingEvent {
  return {
    kind: "ignored",
    provider: CREEM_PROVIDER,
    eventId,
    eventType,
    environment,
    ...(extra.transactionId !== undefined ? { transactionId: extra.transactionId } : {}),
    ...(extra.originalTransactionId !== undefined
      ? { originalTransactionId: extra.originalTransactionId }
      : {}),
    reason,
    ...(extra.extraOutcome ? { extraOutcome: extra.extraOutcome } : {}),
  };
}

function transactionLine(productId: string | null, grossMinor: number, taxMinor: number) {
  // Creem's single-product checkout and subscription payloads carry no per-line amounts; the
  // whole payment is one line for the product so web product eligibility still applies.
  return [
    {
      productId,
      amountMinor: Math.max(0, grossMinor),
      taxMinor: Math.min(Math.max(0, taxMinor), Math.max(0, grossMinor)),
    },
  ];
}

function orderAmounts(order: CreemOrder): { gross: number; tax: number } {
  const gross = count(order.amount_paid) ?? count(order.amount_due) ?? count(order.amount) ?? 0;
  const tax = count(order.tax_amount) ?? 0;
  return { gross: Math.max(0, gross), tax: Math.max(0, tax) };
}

function transactionAmounts(transaction: CreemTransaction): { gross: number; tax: number } {
  const tax = count(transaction.tax_amount) ?? 0;
  const gross = count(transaction.amount_paid) ?? count(transaction.amount) ?? 0;
  return { gross: Math.max(0, gross), tax: Math.max(0, tax) };
}

function currencyOf(...values: unknown[]): string | null {
  for (const value of values) {
    const currency = text(value);
    if (currency && /^[A-Za-z]{3}$/.test(currency)) return currency.toLowerCase();
  }
  return null;
}

async function translateCheckoutCompleted(
  deps: CreemTranslateDeps,
  event: Partial<CreemWebhookEvent>,
  eventId: string,
  eventType: string,
  occurredAt: Date,
): Promise<CanonicalBillingEvent> {
  const checkout = isRecord(event.object) ? (event.object as CreemCheckout) : null;
  const environment = creemEnvironment(modeOf(checkout, checkout?.order), deps.mode);
  if (!checkout) return ignored(eventId, eventType, environment, "checkout_without_object");
  const order = isRecord(checkout.order) ? checkout.order : null;
  const subscription = subscriptionOf(checkout.subscription);
  const transactionId = text(order?.transaction);
  const isSubscription =
    order?.type === "recurring" ||
    subscription !== null ||
    (typeof checkout.subscription === "string" && checkout.subscription.length > 0);
  if (isSubscription) {
    // Subscriptions earn from subscription.paid (first payment and every renewal), never here.
    return ignored(eventId, eventType, environment, "subscription_handled_by_subscription_paid", {
      transactionId: transactionId ?? text(order?.id),
      originalTransactionId: subscriptionIdOf(checkout.subscription),
    });
  }
  if (!order) {
    return ignored(eventId, eventType, environment, "checkout_without_order");
  }
  if (order.status && order.status !== "paid") {
    return ignored(eventId, eventType, environment, "checkout_not_paid", {
      transactionId: transactionId ?? text(order.id),
    });
  }
  const customer = customerOf(checkout.customer ?? order.customer);
  if (!customer.id) {
    return ignored(eventId, eventType, environment, "no_customer");
  }
  const paymentId = transactionId ?? text(order.id);
  if (!paymentId) {
    return ignored(eventId, eventType, environment, "no_transaction");
  }
  const productId = productIdOf(checkout.product) ?? text(order.product);
  const product = productOf(checkout.product);
  const { gross, tax } = orderAmounts(order);
  const currency = currencyOf(order.fx_currency, order.currency, product?.currency);
  // Never guess the currency of money: a payment without one is recorded as skipped.
  if (!currency) {
    return ignored(eventId, eventType, environment, "no_currency", { transactionId: paymentId });
  }
  const attribution = await attributionFor({
    db: deps.db,
    metadata: [metadataOf(checkout.metadata), customer.metadata],
    discountIds: discountIdsOf(checkout.discount, order.discount),
    customer,
    deps,
  });
  const customerKey = creemCustomerKey(customer.id);
  return {
    kind: "transaction.succeeded",
    provider: CREEM_PROVIDER,
    eventId,
    eventType,
    environment,
    transactionId: paymentId,
    originalTransactionId: text(order.id) ?? paymentId,
    customerKey,
    candidateCustomerKeys: [customerKey],
    paymentKey: creemPaymentKey(paymentId),
    productId: productId ?? "creem_unknown",
    amountMinor: gross,
    taxMinor: tax,
    currency,
    occurredAt,
    lineItems: transactionLine(productId, gross, tax),
    isOneTime: true,
    subscriptionExpiresAt: null,
    attribution,
    extraOutcome: {
      orderId: text(order.id),
      discountId: discountIdsOf(checkout.discount, order.discount)[0] ?? null,
    },
  };
}

async function translateSubscriptionPaid(
  deps: CreemTranslateDeps,
  event: Partial<CreemWebhookEvent>,
  eventId: string,
  eventType: string,
  occurredAt: Date,
): Promise<CanonicalBillingEvent> {
  const subscription = subscriptionOf(event.object);
  const environment = creemEnvironment(modeOf(subscription), deps.mode);
  if (!subscription) {
    return ignored(eventId, eventType, environment, "subscription_without_object");
  }
  const subscriptionId = text(subscription.id);
  const customer = customerOf(subscription.customer);
  if (!customer.id) {
    return ignored(eventId, eventType, environment, "no_customer");
  }
  const transaction = isRecord(subscription.last_transaction)
    ? subscription.last_transaction
    : null;
  const paymentId = text(transaction?.id) ?? text(subscription.last_transaction_id);
  if (!paymentId) {
    return ignored(eventId, eventType, environment, "subscription_payment_without_transaction");
  }
  if (transaction?.status && transaction.status !== "paid") {
    return ignored(eventId, eventType, environment, `transaction_${transaction.status}`, {
      transactionId: paymentId,
      originalTransactionId: subscriptionId,
    });
  }
  const product = productOf(subscription.product);
  const items = Array.isArray(subscription.items) ? subscription.items : [];
  const productId =
    productIdOf(subscription.product) ??
    text(items.find((item) => isRecord(item) && text(item.product_id))?.product_id) ??
    null;
  const { gross, tax } =
    transaction !== null
      ? transactionAmounts(transaction)
      : (() => {
          const price = count(product?.price) ?? 0;
          return { gross: price, tax: 0 };
        })();
  const currency = currencyOf(transaction?.currency, product?.currency);
  if (!currency) {
    return ignored(eventId, eventType, environment, "no_currency", {
      transactionId: paymentId,
      originalTransactionId: subscriptionId,
    });
  }
  const attribution = await attributionFor({
    db: deps.db,
    metadata: [metadataOf(subscription.metadata), customer.metadata],
    discountIds: discountIdsOf(subscription.discount),
    customer,
    deps,
  });
  const customerKey = creemCustomerKey(customer.id);
  const purchasedAt = parseDate(subscription.created_at, occurredAt);
  const periodEnd =
    text(subscription.current_period_end_date) ?? text(subscription.next_transaction_date);
  return {
    kind: "transaction.succeeded",
    provider: CREEM_PROVIDER,
    eventId,
    eventType,
    environment,
    transactionId: paymentId,
    originalTransactionId: subscriptionId ?? paymentId,
    customerKey,
    candidateCustomerKeys: [customerKey],
    paymentKey: creemPaymentKey(paymentId),
    productId: productId ?? "creem_unknown",
    amountMinor: gross,
    taxMinor: tax,
    currency,
    occurredAt,
    lineItems: transactionLine(productId, gross, tax),
    purchasedAt,
    isOneTime: false,
    subscriptionExpiresAt: periodEnd ? parseDate(periodEnd, occurredAt) : null,
    attribution,
    extraOutcome: {
      subscriptionId,
      discountId: discountIdsOf(subscription.discount)[0] ?? null,
    },
  };
}

async function translateSubscriptionTrialing(
  deps: CreemTranslateDeps,
  event: Partial<CreemWebhookEvent>,
  eventId: string,
  eventType: string,
  occurredAt: Date,
): Promise<CanonicalBillingEvent> {
  const subscription = subscriptionOf(event.object);
  const environment = creemEnvironment(modeOf(subscription), deps.mode);
  if (!subscription) {
    return ignored(eventId, eventType, environment, "subscription_without_object");
  }
  const subscriptionId = text(subscription.id);
  if (!subscriptionId) {
    return ignored(eventId, eventType, environment, "subscription_without_id");
  }
  const customer = customerOf(subscription.customer);
  if (!customer.id) {
    return ignored(eventId, eventType, environment, "no_customer");
  }
  // Unverified: Creem's trial docs do not say whether a paid trial's checkout fee also fires
  // subscription.paid with the trial transaction; a free trial has no payment, so this $0 event
  // locks the referral and any paid trial fee is conservatively left unearned.
  const product = productOf(subscription.product);
  const items = Array.isArray(subscription.items) ? subscription.items : [];
  const productId =
    productIdOf(subscription.product) ??
    text(items.find((item) => isRecord(item) && text(item.product_id))?.product_id) ??
    null;
  // A $0 trial earns nothing, so its currency only labels the locked referral.
  const currency = currencyOf(product?.currency) ?? "usd";
  const attribution = await attributionFor({
    db: deps.db,
    metadata: [metadataOf(subscription.metadata), customer.metadata],
    discountIds: discountIdsOf(subscription.discount),
    customer,
    deps,
  });
  const customerKey = creemCustomerKey(customer.id);
  const periodEnd = text(subscription.current_period_end_date);
  return {
    kind: "transaction.succeeded",
    provider: CREEM_PROVIDER,
    eventId,
    eventType,
    environment,
    transactionId: subscriptionId,
    originalTransactionId: subscriptionId,
    customerKey,
    candidateCustomerKeys: [customerKey],
    paymentKey: creemTrialPaymentKey(subscriptionId),
    productId: productId ?? "creem_unknown",
    amountMinor: 0,
    taxMinor: 0,
    currency,
    occurredAt,
    lineItems: transactionLine(productId, 0, 0),
    purchasedAt: parseDate(subscription.created_at, occurredAt),
    isOneTime: false,
    subscriptionExpiresAt: periodEnd ? parseDate(periodEnd, occurredAt) : null,
    attribution,
    extraOutcome: { subscriptionId, trial: true },
  };
}

function translateSubscriptionUpdate(
  event: Partial<CreemWebhookEvent>,
  eventId: string,
  eventType: string,
  occurredAt: Date,
  mode: CreemMode,
): CanonicalBillingEvent {
  // Unverified: Creem's upgrade docs describe prorated charges but do not name the webhook that
  // carries them; we assume the charge arrives as subscription.paid (with its transaction) and
  // this update only keeps the referral on the subscription's customer key.
  const subscription = subscriptionOf(event.object);
  const environment = creemEnvironment(modeOf(subscription), mode);
  if (!subscription) {
    return ignored(eventId, eventType, environment, "subscription_without_object");
  }
  const customer = customerOf(subscription.customer);
  if (!customer.id) {
    return ignored(eventId, eventType, environment, "no_customer");
  }
  const customerKey = creemCustomerKey(customer.id);
  const subscriptionId = text(subscription.id);
  const periodEnd = text(subscription.current_period_end_date);
  return {
    kind: "subscription.product_changed",
    provider: CREEM_PROVIDER,
    eventId,
    eventType,
    environment,
    transactionId: subscriptionId,
    originalTransactionId: subscriptionId,
    fromCustomerKeys: [customerKey],
    toCustomerKey: customerKey,
    subscriptionExpiresAt: periodEnd ? parseDate(periodEnd, occurredAt) : undefined,
    nextSyncAt: null,
    extraOutcome: { subscriptionId, productId: productIdOf(subscription.product) },
  };
}

function translateSubscriptionEnded(
  event: Partial<CreemWebhookEvent>,
  eventId: string,
  eventType: string,
  occurredAt: Date,
  mode: CreemMode,
): CanonicalBillingEvent {
  const subscription = subscriptionOf(event.object);
  const environment = creemEnvironment(modeOf(subscription), mode);
  if (!subscription) {
    return ignored(eventId, eventType, environment, "subscription_without_object");
  }
  const customer = customerOf(subscription.customer);
  if (!customer.id) {
    return ignored(eventId, eventType, environment, "no_customer");
  }
  const subscriptionId = text(subscription.id);
  const endedAt =
    eventType === "subscription.canceled"
      ? parseDate(subscription.canceled_at, occurredAt)
      : parseDate(subscription.current_period_end_date, occurredAt);
  return {
    kind: "subscription.expired",
    provider: CREEM_PROVIDER,
    eventId,
    eventType,
    environment,
    transactionId: subscriptionId,
    originalTransactionId: subscriptionId,
    candidateCustomerKeys: [creemCustomerKey(customer.id)],
    endedAt,
    extraOutcome: { subscriptionId, status: text(subscription.status) },
  };
}

function translateRefund(
  event: Partial<CreemWebhookEvent>,
  eventId: string,
  eventType: string,
  mode: CreemMode,
): CanonicalBillingEvent {
  const refund = isRecord(event.object) ? (event.object as CreemRefund) : null;
  const environment = creemEnvironment(modeOf(refund, refund?.transaction), mode);
  if (!refund) return ignored(eventId, eventType, environment, "refund_without_object");
  if (refund.status && refund.status !== "succeeded") {
    return ignored(eventId, eventType, environment, `refund_${refund.status}`, {
      transactionId: text(refund.id),
    });
  }
  const transaction = isRecord(refund.transaction) ? refund.transaction : null;
  const transactionId = text(transaction?.id);
  if (!transaction || !transactionId) {
    return ignored(eventId, eventType, environment, "refund_without_transaction");
  }
  const { gross, tax } = transactionAmounts(transaction);
  const refundAmount = count(refund.refund_amount) ?? 0;
  // Unverified: the documented full refund carries the gross paid amount (tax included); for a
  // partial refund we scale its tax share proportionally because the docs do not separate it.
  const netReversal = creemNetReversalMinor({
    grossAmount: refundAmount,
    amountPaid: gross,
    taxAmount: tax,
  });
  const netPaid = creemNetPaidMinor(gross, tax);
  const paymentKey = creemPaymentKey(transactionId);
  return {
    kind: "transaction.refunded",
    provider: CREEM_PROVIDER,
    eventId,
    eventType,
    environment,
    transactionId: text(refund.id) ?? transactionId,
    originalTransactionId: text(transaction.subscription),
    paymentKey,
    reason: "refund",
    ...(refundAmount > 0
      ? { refunded: { amountMinor: netReversal, ofMinor: netPaid, incremental: true } }
      : {}),
    extraOutcome: {
      refundId: text(refund.id),
      refundReason: text(refund.reason),
      grossRefundMinor: refundAmount,
    },
  };
}

function translateDispute(
  event: Partial<CreemWebhookEvent>,
  eventId: string,
  eventType: string,
  mode: CreemMode,
): CanonicalBillingEvent {
  const dispute = isRecord(event.object) ? (event.object as CreemDispute) : null;
  const environment = creemEnvironment(modeOf(dispute, dispute?.transaction), mode);
  if (!dispute) return ignored(eventId, eventType, environment, "dispute_without_object");
  const transaction = isRecord(dispute.transaction) ? dispute.transaction : null;
  const transactionId = text(transaction?.id);
  if (!transaction || !transactionId) {
    return ignored(eventId, eventType, environment, "dispute_without_transaction");
  }
  const { gross, tax } = transactionAmounts(transaction);
  const disputed = count(dispute.amount) ?? 0;
  const netReversal = creemNetReversalMinor({
    grossAmount: disputed,
    amountPaid: gross,
    taxAmount: tax,
  });
  const netPaid = creemNetPaidMinor(gross, tax);
  return {
    kind: "transaction.refunded",
    provider: CREEM_PROVIDER,
    eventId,
    eventType,
    environment,
    transactionId: text(dispute.id) ?? transactionId,
    originalTransactionId: text(transaction.subscription),
    paymentKey: creemPaymentKey(transactionId),
    reason: "dispute",
    // A dispute can be won (in principle), so append a reversal instead of voiding.
    reversible: true,
    ...(disputed > 0
      ? { refunded: { amountMinor: netReversal, ofMinor: netPaid, incremental: true } }
      : {}),
    extraOutcome: { disputeId: text(dispute.id), grossDisputeMinor: disputed },
  };
}

/** Translates one verified Creem webhook payload into canonical events. Never throws for skips. */
export async function translateCreemEvent(
  deps: CreemTranslateDeps,
  rawEvent: unknown,
): Promise<CanonicalBillingEvent[]> {
  const event: Partial<CreemWebhookEvent> = isRecord(rawEvent) ? rawEvent : {};
  const eventType = text(event.eventType) ?? "unknown";
  const rawId = text(event.id);
  const eventId = rawId
    ? creemEventKey(rawId)
    : `creem:missing-id:${String(event.created_at ?? "0")}`;
  const occurredAt = occurredAtOf(event, deps.now);
  const object = isRecord(event.object) ? event.object : null;
  const environment = creemEnvironment(modeOf(object, object?.transaction), deps.mode);
  const category = classifyCreemEventType(eventType);

  switch (category) {
    case "checkout_completed":
      return [await translateCheckoutCompleted(deps, event, eventId, eventType, occurredAt)];
    case "subscription_paid":
      return [await translateSubscriptionPaid(deps, event, eventId, eventType, occurredAt)];
    case "subscription_trialing":
      return [await translateSubscriptionTrialing(deps, event, eventId, eventType, occurredAt)];
    case "subscription_update":
      return [translateSubscriptionUpdate(event, eventId, eventType, occurredAt, deps.mode)];
    case "subscription_ended":
      return [translateSubscriptionEnded(event, eventId, eventType, occurredAt, deps.mode)];
    case "refund":
      return [translateRefund(event, eventId, eventType, deps.mode)];
    case "dispute":
      return [translateDispute(event, eventId, eventType, deps.mode)];
    default:
      return [
        ignored(eventId, eventType, environment, "event_type_ignored", {
          transactionId: text(object?.id),
        }),
      ];
  }
}

/** Inbound webhook handler for Creem: verify `creem-signature`, translate and apply inline. */
export async function ingestCreemWebhook(input: {
  request: Request;
  db: Database;
  env: CreemEnv;
  jobs: JobSender;
  now?: () => Date;
}): Promise<Response> {
  const credentials = await creemCredentials.read(input.db, input.env);
  const mode = creemEffectiveMode(credentials);
  const client = credentials.apiKey
    ? createCreemClient({ apiKey: credentials.apiKey, mode })
    : null;
  const now = input.now ?? (() => new Date());
  return ingestWebBillingWebhook({
    request: input.request,
    provider: CREEM_PROVIDER,
    secret: credentials.webhookSecret,
    verify: verifyCreemWebhookSignature,
    translate: (rawEvent) =>
      translateCreemEvent(
        {
          db: input.db,
          mode,
          now: now(),
          ...(client
            ? { customerEmail: (customerId: string) => client.getCustomerEmail(customerId) }
            : {}),
        },
        rawEvent,
      ),
    db: input.db,
    jobs: input.jobs,
    env: input.env,
    now,
  });
}
