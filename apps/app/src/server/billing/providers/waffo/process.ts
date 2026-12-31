import {
  classifyWaffoEventType,
  isWaffoTestEvent,
  verifyWaffoWebhook,
  WAFFO_PROVIDER,
  WAFFO_PUBLIC_KEYS,
  waffoAmountMinor,
  waffoCustomerKey,
  waffoDisputeReturned,
  waffoEventKey,
  waffoPaymentAmounts,
  waffoPaymentKey,
  waffoRefundAmounts,
  waffoTrialPaymentKey,
  type WaffoEnvironment,
  type WaffoEventData,
} from "@betterrewards/waffo";
import type { Database } from "../../../db/index";
import type { ProviderMode } from "../../../provider-config";
import type { JobSender } from "../../../queue";
import type { CanonicalBillingEvent } from "../../canonical";
import { clickIdFromMetadata, promotionCodePartner } from "../../web/attribution";
import { ingestWebBillingWebhook } from "../../web/ingest";
import type { WaffoClient, WaffoPaymentFacts } from "./client";
import { readWaffoCredentials, waffoClientFor } from "./config";
import type { WaffoEnv } from "./env";

export type WaffoTranslateDeps = {
  db: Database;
  mode: ProviderMode;
  storeId: string;
  client: Pick<WaffoClient, "getPayment" | "getSubscription">;
  /** The environment whose key signed the delivery. */
  signedBy: WaffoEnvironment;
  now: Date;
};

/** What every canonical event of one delivery shares. */
type EventBase = {
  provider: typeof WAFFO_PROVIDER;
  eventId: string;
  eventType: string;
  environment: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function parseDate(value: unknown, fallback: Date): Date {
  const date = new Date(text(value) ?? Number.NaN);
  return Number.isNaN(date.getTime()) ? fallback : date;
}

function currencyOf(value: unknown): string | null {
  const currency = text(value);
  return currency && /^[A-Za-z]{3}$/.test(currency) ? currency.toLowerCase() : null;
}

/** The parts of a payment (or a free trial's start) that do not depend on its amount. */
async function purchaseOf(
  deps: WaffoTranslateDeps,
  data: WaffoEventData,
  facts: WaffoPaymentFacts,
  customerKey: string,
  occurredAt: Date,
) {
  const codeId = facts.discount?.promotionCodeId;
  return {
    customerKey,
    candidateCustomerKeys: [customerKey],
    productId: facts.productId ?? "waffo_unknown",
    occurredAt,
    // A renewal belongs to the purchase that started its order.
    purchasedAt: parseDate(facts.orderCreatedAt, occurredAt),
    subscriptionExpiresAt: facts.currentPeriodEnd
      ? parseDate(facts.currentPeriodEnd, occurredAt)
      : null,
    attribution: {
      clickId: clickIdFromMetadata(data.orderMetadata),
      promotionCodePartnerId: codeId ? await promotionCodePartner(deps.db, [codeId]) : null,
      customerEmail: text(data.buyerEmail),
    },
    extraOutcome: { orderId: text(data.orderId), promotionCodeId: codeId ?? null },
  };
}

async function translatePayment(
  deps: WaffoTranslateDeps,
  base: EventBase,
  data: WaffoEventData,
  occurredAt: Date,
): Promise<CanonicalBillingEvent> {
  const paymentId = text(data.paymentId);
  if (!paymentId) return { kind: "ignored", ...base, reason: "no_payment" };
  const ignored = (reason: string): CanonicalBillingEvent => ({
    kind: "ignored",
    ...base,
    transactionId: paymentId,
    originalTransactionId: text(data.orderId),
    reason,
  });
  const customerKey = waffoCustomerKey(data.buyerEmail ?? "");
  if (!customerKey) return ignored("no_customer");
  const currency = currencyOf(data.currency);
  if (!currency) return ignored("no_currency");
  const amounts = waffoPaymentAmounts(data, currency);
  if (!amounts) return ignored("no_amount");

  // The webhook names neither the product nor the discount code. Without them a partner's sale
  // could go uncredited, so a failed read fails the delivery and Waffo sends it again.
  const facts = await deps.client.getPayment(paymentId);
  if (!facts) throw new Error(`Waffo payment ${paymentId} is not readable yet`);
  const purchase = await purchaseOf(deps, data, facts, customerKey, occurredAt);
  return {
    kind: "transaction.succeeded",
    ...base,
    ...purchase,
    transactionId: paymentId,
    originalTransactionId: text(data.orderId) ?? paymentId,
    paymentKey: waffoPaymentKey(paymentId),
    amountMinor: amounts.grossMinor,
    taxMinor: amounts.taxMinor,
    currency,
    lineItems: [
      { productId: facts.productId, amountMinor: amounts.grossMinor, taxMinor: amounts.taxMinor },
    ],
    isOneTime: base.eventType === "order.completed",
  };
}

/** A new subscription earns from its payments; only a trial's start is worth recording here. */
async function translateActivation(
  deps: WaffoTranslateDeps,
  base: EventBase,
  data: WaffoEventData,
  occurredAt: Date,
): Promise<CanonicalBillingEvent> {
  const orderId = text(data.orderId);
  if (!orderId) return { kind: "ignored", ...base, reason: "no_order" };
  const ignored = (reason: string): CanonicalBillingEvent => ({
    kind: "ignored",
    ...base,
    transactionId: orderId,
    reason,
  });
  const customerKey = waffoCustomerKey(data.buyerEmail ?? "");
  if (!customerKey) return ignored("no_customer");
  const facts = await deps.client.getSubscription(orderId);
  if (!facts) throw new Error(`Waffo subscription ${orderId} is not readable yet`);
  if (!facts.isInTrial) return ignored("earned_by_its_payment");
  return {
    kind: "transaction.succeeded",
    ...base,
    ...(await purchaseOf(deps, data, facts, customerKey, occurredAt)),
    transactionId: orderId,
    originalTransactionId: orderId,
    paymentKey: waffoTrialPaymentKey(orderId),
    amountMinor: 0,
    // Nothing was paid, so the currency only labels the locked referral.
    currency: currencyOf(data.currency) ?? "usd",
    lineItems: [{ productId: facts.productId, amountMinor: 0, taxMinor: 0 }],
    isOneTime: false,
  };
}

function translateRefund(base: EventBase, data: WaffoEventData, refundId: string | null) {
  const paymentId = text(data.paymentId);
  if (!paymentId) return { kind: "ignored" as const, ...base, reason: "no_payment" };
  const currency = currencyOf(data.currency);
  const amounts = currency ? waffoRefundAmounts(data, currency) : null;
  return {
    kind: "transaction.refunded" as const,
    ...base,
    transactionId: refundId,
    originalTransactionId: text(data.orderId),
    paymentKey: waffoPaymentKey(paymentId),
    reason: "refund",
    ...(amounts
      ? {
          refunded: {
            amountMinor: amounts.netRefundMinor,
            ofMinor: amounts.netPaidMinor,
            incremental: true,
          },
        }
      : {}),
    extraOutcome: { refundReason: text(data.refundReason) },
  };
}

function translateDispute(
  base: EventBase,
  data: WaffoEventData,
  filed: boolean,
): CanonicalBillingEvent {
  const paymentId = text(data.paymentId);
  const chargeback = data.chargeback;
  const chargebackId = text(chargeback?.chargebackId);
  if (!paymentId || !chargebackId) {
    return { kind: "ignored", ...base, reason: "no_payment" };
  }
  const shared = {
    ...base,
    transactionId: chargebackId,
    originalTransactionId: text(data.orderId),
    paymentKey: waffoPaymentKey(paymentId),
    extraOutcome: { disputeStatus: text(chargeback?.status) },
  };
  if (!filed) {
    // Unverified: the test environment cannot raise a chargeback; statuses are from the docs.
    if (!waffoDisputeReturned(chargeback?.status)) {
      return { ...shared, kind: "ignored", reason: "dispute_not_returned" };
    }
    return {
      ...shared,
      kind: "transaction.refund_reversed",
      // A second cycle is its own case; winning it returns what the first one took as well.
      match:
        text(chargeback?.lifeCycle) === "SECOND_CYCLE"
          ? { reason: "dispute" }
          : { transactionId: chargebackId },
    };
  }
  const currency = currencyOf(data.currency);
  const disputed =
    currency && currencyOf(chargeback?.currency) === currency
      ? waffoAmountMinor(chargeback?.disputedAmount, currency)
      : null;
  const paid = currency ? waffoAmountMinor(data.amount, currency) : null;
  return {
    ...shared,
    kind: "transaction.refunded",
    reason: "dispute",
    reversible: true,
    // Part of the payment, both tax-inclusive; anything else is the whole of it.
    ...(disputed && paid && disputed < paid
      ? { refunded: { amountMinor: disputed, ofMinor: paid, incremental: true } }
      : {}),
  };
}

/**
 * Translates one verified delivery into canonical events. Waffo signs every merchant's events
 * with the same key, so an event of another store is someone else's: it is not even recorded.
 * Throws when a read it needs fails, so that Waffo delivers again.
 */
export async function translateWaffoEvent(
  deps: WaffoTranslateDeps,
  rawEvent: unknown,
): Promise<CanonicalBillingEvent[]> {
  if (!isRecord(rawEvent) || rawEvent.storeId !== deps.storeId) return [];
  const eventType = text(rawEvent.eventType);
  const eventId = text(rawEvent.eventId);
  if (!eventType || !eventId) return [];
  const data: WaffoEventData = isRecord(rawEvent.data) ? rawEvent.data : {};
  const base: EventBase = {
    provider: WAFFO_PROVIDER,
    eventId: waffoEventKey(eventType, eventId),
    eventType,
    environment: deps.signedBy === "prod" ? "Production" : "Sandbox",
  };

  // The dashboard signs its test events with the test key, on a live store too.
  if (isWaffoTestEvent(data)) return [{ kind: "test", ...base }];
  const expected: WaffoEnvironment = deps.mode === "live" ? "prod" : "test";
  if (deps.signedBy !== expected || rawEvent.mode !== expected) return [];

  const sentAt = parseDate(rawEvent.timestamp, deps.now);
  switch (classifyWaffoEventType(eventType)) {
    case "payment":
      return [await translatePayment(deps, base, data, parseDate(data.paymentTimestamp, sentAt))];
    case "subscription_activated":
      return [await translateActivation(deps, base, data, sentAt)];
    case "subscription_ended": {
      const customerKey = waffoCustomerKey(data.buyerEmail ?? "");
      return [
        {
          kind: "subscription.expired",
          ...base,
          transactionId: text(data.orderId),
          candidateCustomerKeys: customerKey ? [customerKey] : [],
          endedAt: sentAt,
        },
      ];
    }
    case "refund":
      return [translateRefund(base, data, text(rawEvent.id))];
    case "dispute_filed":
      return [translateDispute(base, data, true)];
    case "dispute_updated":
      return [translateDispute(base, data, false)];
    default:
      return [{ kind: "ignored", ...base, reason: "event_type_ignored" }];
  }
}

/** Inbound webhook handler for Waffo: verify the platform signature, translate, apply inline. */
export async function ingestWaffoWebhook(input: {
  request: Request;
  db: Database;
  env: WaffoEnv;
  jobs: JobSender;
  fetch?: typeof fetch;
  now?: () => Date;
}): Promise<Response> {
  const credentials = await readWaffoCredentials(input.db, input.env);
  const client = waffoClientFor(credentials, input.fetch ? { fetch: input.fetch } : {});
  const now = input.now ?? (() => new Date());
  const expected: WaffoEnvironment = credentials.mode === "live" ? "prod" : "test";
  const publicKeys = {
    ...WAFFO_PUBLIC_KEYS,
    ...(input.env.WAFFO_WEBHOOK_PUBLIC_KEY
      ? { [expected]: input.env.WAFFO_WEBHOOK_PUBLIC_KEY }
      : {}),
  };
  return ingestWebBillingWebhook({
    request: input.request,
    provider: WAFFO_PROVIDER,
    // No secret of the merchant's: a connected store is what makes the endpoint live.
    secret: client ? publicKeys[expected] : null,
    verify: ({ headers, body, now: at }) =>
      verifyWaffoWebhook({ headers, body, publicKeys, now: at }),
    translate: (rawEvent, signedBy) =>
      client
        ? translateWaffoEvent(
            {
              db: input.db,
              mode: credentials.mode,
              storeId: client.storeId,
              client,
              signedBy: signedBy === "prod" ? "prod" : "test",
              now: now(),
            },
            rawEvent,
          )
        : [],
    db: input.db,
    jobs: input.jobs,
    env: input.env,
    now,
  });
}
