import {
  classifyPaddleAdjustment,
  classifyPaddleEvent,
  paddleAmountToMinor,
  paddleCustomerKey,
  paddlePaymentKey,
  type PaddleAdjustment,
  type PaddleEvent,
  type PaddleSubscription,
  type PaddleTransaction,
  verifyPaddleSignature,
} from "@betterrewards/paddle";
import { and, desc, eq, lte, min, ne, sql } from "drizzle-orm";
import type { Database } from "../../../db/index";
import { billingEvents, referrals } from "../../../db/schema/index";
import type { JobSender } from "../../../queue";
import { type CanonicalBillingEvent, type CanonicalLineItem } from "../../canonical";
import { clickIdFromMetadata, promotionCodePartner } from "../../web/attribution";
import { ingestWebBillingWebhook } from "../../web/ingest";
import { createPaddleClient, type PaddleClient } from "./client";
import { resolvePaddleConnection } from "./config";
import type { PaddleEnv } from "./env";

type TranslateDeps = {
  db: Database;
  client: PaddleClient | null;
  environment: string;
  now: Date;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseEvent(raw: unknown): PaddleEvent {
  if (!isRecord(raw)) throw new Error("Paddle webhook payload is not an object");
  const { event_id, event_type, occurred_at, data } = raw;
  if (typeof event_id !== "string" || !event_id) {
    throw new Error("Paddle webhook payload has no event_id");
  }
  if (typeof event_type !== "string" || !event_type) {
    throw new Error("Paddle webhook payload has no event_type");
  }
  if (typeof occurred_at !== "string" || !parseDate(occurred_at)) {
    throw new Error("Paddle webhook payload has no valid occurred_at");
  }
  if (!isRecord(data)) throw new Error("Paddle webhook payload has no data object");
  return {
    event_id,
    event_type,
    occurred_at,
    notification_id: typeof raw.notification_id === "string" ? raw.notification_id : undefined,
    data,
  };
}

function ignoredEvent(input: {
  eventId: string;
  eventType: string;
  environment: string;
  transactionId?: string | null;
  originalTransactionId?: string | null;
  reason: string;
  extraOutcome?: Record<string, unknown>;
}): CanonicalBillingEvent {
  return {
    kind: "ignored",
    provider: "paddle",
    eventId: input.eventId,
    eventType: input.eventType,
    environment: input.environment,
    ...(input.transactionId !== undefined ? { transactionId: input.transactionId } : {}),
    ...(input.originalTransactionId !== undefined
      ? { originalTransactionId: input.originalTransactionId }
      : {}),
    reason: input.reason,
    ...(input.extraOutcome ? { extraOutcome: input.extraOutcome } : {}),
  };
}

function minorOrZero(value: unknown): number | null {
  if (value === undefined || value === null) return 0;
  return paddleAmountToMinor(value);
}

type ParsedTransactionAmounts = {
  amountMinor: number;
  taxMinor: number;
  netMinor: number;
  lineItems?: CanonicalLineItem[];
};

function transactionAmounts(transaction: PaddleTransaction): ParsedTransactionAmounts | null {
  const rawLines = transaction.details?.line_items ?? [];
  let lineItems: CanonicalLineItem[] | undefined;
  if (rawLines.length > 0) {
    const parsed: CanonicalLineItem[] = [];
    for (const line of rawLines) {
      const total = paddleAmountToMinor(line.totals?.total);
      const tax = minorOrZero(line.totals?.tax);
      if (total === null || tax === null) return null;
      parsed.push({
        productId: line.product?.id ?? null,
        amountMinor: total,
        taxMinor: tax,
      });
    }
    lineItems = parsed;
  }
  const totals = transaction.details?.totals;
  const totalFromTotals = totals?.total === undefined ? null : paddleAmountToMinor(totals.total);
  const taxFromTotals = totals === undefined ? null : minorOrZero(totals.tax);
  if (totalFromTotals === null && !lineItems) return null;
  if (taxFromTotals === null) return null;
  const amountMinor =
    totalFromTotals ?? (lineItems ?? []).reduce((sum, line) => sum + line.amountMinor, 0);
  const taxMinor =
    totals?.tax !== undefined
      ? taxFromTotals
      : (lineItems ?? []).reduce((sum, line) => sum + line.taxMinor, 0);
  // Customer credit (from an earlier downgrade or adjustment) can pay part of a transaction:
  // `grand_total` is what was charged. Scale to it, as Stripe scales an invoice to `amount_paid`.
  const grandTotal =
    totals?.grand_total === undefined ? null : paddleAmountToMinor(totals.grand_total);
  if (grandTotal !== null && grandTotal >= 0 && grandTotal < amountMinor && amountMinor > 0) {
    const scale = (value: number) => Math.floor((value * grandTotal) / amountMinor);
    const scaledTax = scale(taxMinor);
    return {
      amountMinor: grandTotal,
      taxMinor: scaledTax,
      netMinor: grandTotal - scaledTax,
      ...(lineItems
        ? {
            lineItems: lineItems.map((line) => ({
              ...line,
              amountMinor: scale(line.amountMinor),
              taxMinor: scale(line.taxMinor),
            })),
          }
        : {}),
    };
  }
  return {
    amountMinor,
    taxMinor,
    netMinor: amountMinor - taxMinor,
    ...(lineItems ? { lineItems } : {}),
  };
}

/**
 * When the subscription a renewal pays for started: its earliest recorded payment (including a
 * $0 trial) at or before this payment, so a later click cannot claim it. Falls back to the
 * payment's own time when this instance has seen none (for example a shuffled first delivery).
 */
async function subscriptionStartedAt(
  db: Database,
  subscriptionId: string,
  paidAt: Date,
): Promise<Date> {
  const [row] = await db
    .select({ at: min(billingEvents.providerCreatedAt) })
    .from(billingEvents)
    .where(
      and(
        eq(billingEvents.provider, "paddle"),
        eq(billingEvents.originalTransactionId, subscriptionId),
        eq(billingEvents.eventType, "transaction.completed"),
        ne(billingEvents.status, "ignored"),
        lte(billingEvents.providerCreatedAt, paidAt),
      ),
    );
  return row?.at && row.at.getTime() < paidAt.getTime() ? row.at : paidAt;
}

async function paymentNetMinor(db: Database, transactionId: string): Promise<number | null> {
  const [row] = await db
    .select({ outcome: billingEvents.outcome })
    .from(billingEvents)
    .where(
      and(
        eq(billingEvents.provider, "paddle"),
        eq(billingEvents.eventType, "transaction.completed"),
        eq(billingEvents.transactionId, transactionId),
        eq(billingEvents.status, "processed"),
      ),
    )
    .orderBy(desc(billingEvents.receivedAt))
    .limit(1);
  const outcome = row?.outcome;
  if (
    isRecord(outcome) &&
    typeof outcome.netAmountMinor === "number" &&
    outcome.netAmountMinor > 0
  ) {
    return outcome.netAmountMinor;
  }
  return null;
}

async function chargebackAdjustmentId(db: Database, paymentKey: string): Promise<string | null> {
  const [row] = await db
    .select({ adjustmentId: sql<string | null>`${billingEvents.outcome}->>'adjustmentId'` })
    .from(billingEvents)
    .where(
      and(
        eq(billingEvents.provider, "paddle"),
        eq(billingEvents.status, "processed"),
        sql`${billingEvents.outcome}->>'paymentKey' = ${paymentKey}`,
        sql`${billingEvents.outcome}->>'adjustmentAction' = 'chargeback'`,
      ),
    )
    .orderBy(desc(billingEvents.receivedAt))
    .limit(1);
  return row?.adjustmentId ?? null;
}

async function translateTransaction(
  event: PaddleEvent,
  transaction: PaddleTransaction,
  deps: TranslateDeps,
): Promise<CanonicalBillingEvent[]> {
  const eventId = event.event_id;
  const eventType = event.event_type;
  const ignored = (reason: string, extraOutcome?: Record<string, unknown>) =>
    ignoredEvent({
      eventId,
      eventType,
      environment: deps.environment,
      transactionId: typeof transaction.id === "string" ? transaction.id : null,
      originalTransactionId: transaction.subscription_id ?? null,
      reason,
      ...(extraOutcome ? { extraOutcome } : {}),
    });

  if (transaction.status !== undefined && transaction.status !== "completed") {
    return [ignored("transaction_not_completed")];
  }
  if (typeof transaction.id !== "string" || !transaction.id) {
    throw new Error("Paddle transaction has no id");
  }
  const customerId = transaction.customer_id;
  if (typeof customerId !== "string" || !customerId) return [ignored("no_customer")];
  const amounts = transactionAmounts(transaction);
  if (!amounts) return [ignored("missing_totals")];
  const occurredAt = parseDate(event.occurred_at);
  if (!occurredAt) throw new Error("Paddle event has no valid occurred_at");
  const currency = typeof transaction.currency_code === "string" ? transaction.currency_code : "";
  const subscriptionId =
    typeof transaction.subscription_id === "string" && transaction.subscription_id
      ? transaction.subscription_id
      : null;
  const customerKey = paddleCustomerKey(customerId);
  const paymentKey = paddlePaymentKey(transaction.id);

  const [existingReferral] = await deps.db
    .select({ status: referrals.subscriptionStatus })
    .from(referrals)
    .where(eq(referrals.customerKey, customerKey))
    .limit(1);
  const needsSignals = !existingReferral || existingReferral.status === "expired";

  let clickId: string | null = null;
  let promotionCodePartnerId: string | null = null;
  let customerEmail: string | null = null;
  let subscriptionLookup: PaddleSubscription | null | undefined;
  const loadSubscription = async (): Promise<PaddleSubscription | null> => {
    if (subscriptionLookup === undefined) {
      subscriptionLookup =
        subscriptionId && deps.client
          ? await deps.client.getSubscription(subscriptionId).catch(() => null)
          : null;
    }
    return subscriptionLookup ?? null;
  };
  if (needsSignals) {
    clickId = clickIdFromMetadata(transaction.custom_data);
    if (!clickId && subscriptionId && deps.client) {
      const subscription = await loadSubscription();
      clickId = clickIdFromMetadata(subscription?.custom_data);
    }
    if (typeof transaction.discount_id === "string" && transaction.discount_id) {
      promotionCodePartnerId = await promotionCodePartner(deps.db, [transaction.discount_id]);
    }
    if (deps.client) {
      const customer = await deps.client.getCustomer(customerId).catch(() => null);
      if (!clickId) clickId = clickIdFromMetadata(customer?.custom_data);
      if (clickId || promotionCodePartnerId) customerEmail = customer?.email ?? null;
    }
  }

  const isSubscriptionPayment = subscriptionId !== null;
  const purchasedAt =
    subscriptionId !== null && transaction.origin !== "web" && needsSignals
      ? (parseDate((await loadSubscription())?.started_at) ??
        (await subscriptionStartedAt(deps.db, subscriptionId, occurredAt)))
      : occurredAt;
  const periodEnd = parseDate(transaction.billing_period?.ends_at);
  const primaryProductId =
    amounts.lineItems?.find((line) => line.productId)?.productId ?? "paddle_product";

  return [
    {
      kind: "transaction.succeeded",
      provider: "paddle",
      eventId,
      eventType,
      environment: deps.environment,
      transactionId: transaction.id,
      originalTransactionId: subscriptionId ?? transaction.id,
      customerKey,
      candidateCustomerKeys: [customerKey],
      paymentKey,
      productId: primaryProductId,
      amountMinor: amounts.amountMinor,
      taxMinor: amounts.taxMinor,
      currency,
      occurredAt,
      ...(amounts.lineItems ? { lineItems: amounts.lineItems } : {}),
      purchasedAt,
      isOneTime: !isSubscriptionPayment,
      subscriptionExpiresAt: isSubscriptionPayment && periodEnd ? periodEnd : null,
      attribution: {
        clickId,
        promotionCodePartnerId,
        customerEmail,
      },
      extraOutcome: {
        origin: transaction.origin ?? null,
        discountId: transaction.discount_id ?? null,
        subscriptionId,
        netAmountMinor: amounts.netMinor,
      },
    },
  ];
}

function adjustmentSubtotalMinor(adjustment: PaddleAdjustment): number | null {
  const totals = adjustment.totals;
  const subtotal = totals?.subtotal === undefined ? null : paddleAmountToMinor(totals.subtotal);
  if (subtotal !== null) return Math.abs(subtotal);
  if (totals?.total !== undefined) {
    const total = paddleAmountToMinor(totals.total);
    const tax = minorOrZero(totals.tax);
    if (total !== null && tax !== null) return Math.abs(total - tax);
  }
  return null;
}

async function translateAdjustment(
  event: PaddleEvent,
  adjustment: PaddleAdjustment,
  deps: TranslateDeps,
): Promise<CanonicalBillingEvent[]> {
  const eventId = event.event_id;
  const eventType = event.event_type;
  if (typeof adjustment.id !== "string" || !adjustment.id) {
    throw new Error("Paddle adjustment has no id");
  }
  if (typeof adjustment.transaction_id !== "string" || !adjustment.transaction_id) {
    return [
      ignoredEvent({
        eventId,
        eventType,
        environment: deps.environment,
        transactionId: adjustment.id,
        reason: "adjustment_without_transaction",
      }),
    ];
  }
  if (typeof adjustment.action !== "string" || typeof adjustment.status !== "string") {
    throw new Error("Paddle adjustment has no action/status");
  }
  const paymentKey = paddlePaymentKey(adjustment.transaction_id);
  const originalTransactionId = adjustment.subscription_id ?? adjustment.transaction_id;
  const extraOutcome = {
    adjustmentId: adjustment.id,
    paymentKey,
    adjustmentAction: adjustment.action,
    adjustmentStatus: adjustment.status,
  };
  const kind = classifyPaddleAdjustment(adjustment);
  if (kind === "ignored") {
    return [
      ignoredEvent({
        eventId,
        eventType,
        environment: deps.environment,
        transactionId: adjustment.id,
        originalTransactionId,
        reason: `adjustment_${adjustment.action}_${adjustment.status}`,
        extraOutcome,
      }),
    ];
  }

  if (kind === "refund_reversed") {
    return [
      {
        kind: "transaction.refund_reversed",
        provider: "paddle",
        eventId,
        eventType,
        environment: deps.environment,
        transactionId: adjustment.id,
        originalTransactionId,
        paymentKey,
        match: { transactionId: adjustment.id },
        extraOutcome,
      },
    ];
  }

  if (kind === "dispute_won") {
    const chargebackId = await chargebackAdjustmentId(deps.db, paymentKey);
    return [
      {
        kind: "transaction.refund_reversed",
        provider: "paddle",
        eventId,
        eventType,
        environment: deps.environment,
        transactionId: adjustment.id,
        originalTransactionId,
        paymentKey,
        // Paddle's chargeback_reverse is a new adjustment without the chargeback's id; find the
        // chargeback recorded for this payment, else fall back to matching dispute reversals.
        match: chargebackId ? { transactionId: chargebackId } : { reason: "dispute" },
        extraOutcome,
      },
    ];
  }

  const amountMinor = adjustmentSubtotalMinor(adjustment);
  if (amountMinor === null) {
    return [
      ignoredEvent({
        eventId,
        eventType,
        environment: deps.environment,
        transactionId: adjustment.id,
        originalTransactionId,
        reason: "adjustment_missing_totals",
        extraOutcome,
      }),
    ];
  }
  if (amountMinor <= 0) {
    return [
      ignoredEvent({
        eventId,
        eventType,
        environment: deps.environment,
        transactionId: adjustment.id,
        originalTransactionId,
        reason: "adjustment_zero_amount",
        extraOutcome,
      }),
    ];
  }

  if (kind === "dispute") {
    const ofMinor = await paymentNetMinor(deps.db, adjustment.transaction_id);
    return [
      {
        kind: "transaction.refunded",
        provider: "paddle",
        eventId,
        eventType,
        environment: deps.environment,
        transactionId: adjustment.id,
        originalTransactionId,
        paymentKey,
        reason: "dispute",
        refunded: {
          amountMinor,
          ...(ofMinor && ofMinor > 0 ? { ofMinor } : {}),
          incremental: true,
        },
        reversible: true,
        extraOutcome,
      },
    ];
  }

  // Approved refund: incremental, pre-tax, so partial refunds each reverse their share.
  const ofMinor = await paymentNetMinor(deps.db, adjustment.transaction_id);
  return [
    {
      kind: "transaction.refunded",
      provider: "paddle",
      eventId,
      eventType,
      environment: deps.environment,
      transactionId: adjustment.id,
      originalTransactionId,
      paymentKey,
      reason: "refund",
      refunded: {
        amountMinor,
        ...(ofMinor && ofMinor > 0 ? { ofMinor } : {}),
        incremental: true,
      },
      extraOutcome,
    },
  ];
}

function translateSubscriptionUpdate(
  event: PaddleEvent,
  subscription: PaddleSubscription,
  deps: TranslateDeps,
): CanonicalBillingEvent[] {
  const eventId = event.event_id;
  const eventType = event.event_type;
  if (typeof subscription.id !== "string" || !subscription.id) {
    throw new Error("Paddle subscription has no id");
  }
  if (typeof subscription.customer_id !== "string" || !subscription.customer_id) {
    return [
      ignoredEvent({
        eventId,
        eventType,
        environment: deps.environment,
        transactionId: subscription.id,
        reason: "no_customer",
      }),
    ];
  }
  const customerKey = paddleCustomerKey(subscription.customer_id);
  const occurredAt = parseDate(event.occurred_at) ?? deps.now;
  if (subscription.status === "canceled") {
    const endedAt = parseDate(subscription.canceled_at) ?? occurredAt;
    return [
      {
        kind: "subscription.expired",
        provider: "paddle",
        eventId,
        eventType,
        environment: deps.environment,
        transactionId: subscription.id,
        originalTransactionId: subscription.id,
        candidateCustomerKeys: [customerKey],
        endedAt,
        extraOutcome: { subscriptionStatus: subscription.status },
      },
    ];
  }
  const periodEnd = parseDate(subscription.current_billing_period?.ends_at);
  return [
    {
      kind: "subscription.product_changed",
      provider: "paddle",
      eventId,
      eventType,
      environment: deps.environment,
      transactionId: subscription.id,
      originalTransactionId: subscription.id,
      fromCustomerKeys: [customerKey],
      toCustomerKey: customerKey,
      ...(periodEnd ? { subscriptionExpiresAt: periodEnd } : {}),
      extraOutcome: {
        subscriptionStatus: subscription.status,
        scheduledChange: subscription.scheduled_change?.action ?? null,
        items: (subscription.items ?? []).map((item) => ({
          productId: item.product?.id ?? item.price?.product_id ?? null,
          priceId: item.price?.id ?? null,
          status: item.status ?? null,
        })),
      },
    },
  ];
}

function translateSubscriptionCanceled(
  event: PaddleEvent,
  subscription: PaddleSubscription,
  deps: TranslateDeps,
): CanonicalBillingEvent[] {
  const eventId = event.event_id;
  const eventType = event.event_type;
  if (typeof subscription.id !== "string" || !subscription.id) {
    throw new Error("Paddle subscription has no id");
  }
  if (typeof subscription.customer_id !== "string" || !subscription.customer_id) {
    return [
      ignoredEvent({
        eventId,
        eventType,
        environment: deps.environment,
        transactionId: subscription.id,
        reason: "no_customer",
      }),
    ];
  }
  const occurredAt = parseDate(event.occurred_at) ?? deps.now;
  const endedAt = parseDate(subscription.canceled_at) ?? occurredAt;
  return [
    {
      kind: "subscription.expired",
      provider: "paddle",
      eventId,
      eventType,
      environment: deps.environment,
      transactionId: subscription.id,
      originalTransactionId: subscription.id,
      candidateCustomerKeys: [paddleCustomerKey(subscription.customer_id)],
      endedAt,
      extraOutcome: { subscriptionStatus: subscription.status },
    },
  ];
}

/** Translates one Paddle webhook event into canonical ledger events. */
export async function translatePaddleEvent(
  rawEvent: unknown,
  deps: TranslateDeps,
): Promise<CanonicalBillingEvent[]> {
  const event = parseEvent(rawEvent);
  const category = classifyPaddleEvent(event.event_type);
  if (category === "transaction_completed") {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- payload fields are read defensively
    return translateTransaction(event, event.data as PaddleTransaction, deps);
  }
  if (category === "adjustment") {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- payload fields are read defensively
    return translateAdjustment(event, event.data as PaddleAdjustment, deps);
  }
  if (category === "subscription_updated") {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- payload fields are read defensively
    return translateSubscriptionUpdate(event, event.data as PaddleSubscription, deps);
  }
  if (category === "subscription_canceled") {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- payload fields are read defensively
    return translateSubscriptionCanceled(event, event.data as PaddleSubscription, deps);
  }
  return [
    ignoredEvent({
      eventId: event.event_id,
      eventType: event.event_type,
      environment: deps.environment,
      transactionId: typeof event.data.id === "string" ? event.data.id : null,
      reason: "event_type_not_handled",
    }),
  ];
}

/** Inbound webhook handler for Paddle Billing (`/api/webhooks/billing/paddle`). */
export async function ingestPaddleWebhook(input: {
  request: Request;
  db: Database;
  env: PaddleEnv;
  jobs: JobSender;
  now?: () => Date;
  fetch?: typeof fetch;
  maxBytes?: number;
}): Promise<Response> {
  const { credentials, allowApiReads } = await resolvePaddleConnection(input.db, input.env);
  const mode = credentials?.mode ?? "sandbox";
  const environment = mode === "live" ? "Production" : "Sandbox";
  const client =
    allowApiReads && credentials?.apiKey
      ? createPaddleClient({ apiKey: credentials.apiKey, mode, fetch: input.fetch })
      : null;
  return ingestWebBillingWebhook({
    request: input.request,
    provider: "paddle",
    maxBytes: input.maxBytes,
    secret: credentials?.webhookSecret ?? null,
    verify: ({ headers, body, secret, now }) =>
      verifyPaddleSignature({ headers, body, secret, now }),
    translate: (rawEvent) =>
      translatePaddleEvent(rawEvent, {
        db: input.db,
        client,
        environment,
        now: input.now?.() ?? new Date(),
      }),
    db: input.db,
    jobs: input.jobs,
    env: input.env,
    now: input.now,
  });
}
