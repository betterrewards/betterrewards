import {
  classifyRevenueCatEvent,
  extractRevenueCatReferral,
  extractRevenueCatCustomerEmail,
  isRevenueCatSandboxEvent,
  parseRevenueCatWebhook,
  revenueCatAmountToMinor,
  revenueCatCandidateCustomerKeys,
  revenueCatCustomerKey,
  type RevenueCatEvent,
  revenueCatPaymentKey,
  RevenueCatWebhookError,
  verifyRevenueCatAuthHeader,
} from "@betterrewards/revenuecat";
import { and, desc, eq, gt, inArray, lte, max, min, ne } from "drizzle-orm";
import type { Database } from "../../../db/index";
import { billingEvents, mobileAttributionTokens } from "../../../db/schema/index";
import { installCheckClickFor } from "../../mobile-attribution";
import { BodyTooLargeError, errorResponse, json, readBodyText } from "../../../http";
import type { JobSender } from "../../../queue";
import {
  type CanonicalBillingEvent,
  CLICK_CLOCK_SKEW_MS,
  recordAndApplyCanonicalEvent,
} from "../../canonical";
import { readRevenueCatConfig, type RevenueCatEnv } from "./config";

const MAX_REVENUECAT_WEBHOOK_BYTES = 1024 * 1024;
const ISO_CURRENCY = /^[a-z]{3}$/;

async function resolveClickIdFromBoundUserIds(
  db: Database,
  event: RevenueCatEvent,
): Promise<{ clickId: string; boundAt: Date } | null> {
  const candidates = [
    event.app_user_id,
    event.original_app_user_id,
    ...(event.aliases ?? []),
  ].filter((id): id is string => Boolean(id && id.trim().length > 0));
  if (candidates.length === 0) return null;

  const normalized = [
    ...new Set([
      ...candidates.map((id) => id.trim()),
      ...candidates.map((id) => id.trim().toLowerCase()),
    ]),
  ];
  const [bound] = await db
    .select({
      clickId: mobileAttributionTokens.clickId,
      boundAt: mobileAttributionTokens.updatedAt,
    })
    .from(mobileAttributionTokens)
    .where(and(inArray(mobileAttributionTokens.externalAccountId, normalized)))
    .orderBy(desc(mobileAttributionTokens.updatedAt))
    .limit(1);
  // Else the owner's test device, bound to the install check's code.
  return bound ?? (await installCheckClickFor(db, null, candidates));
}

/**
 * When the subscription a RENEWAL pays for started: its first payment since it last expired, as
 * far as this instance has recorded (provider times, so out-of-order deliveries do not matter).
 * A lapsed customer who pays again starts a new run, as RevenueCat reports a resubscribe as a
 * RENEWAL. Without that history (events recorded before provider times were kept) it is the
 * payment itself.
 */
async function subscriptionRunStart(
  db: Database,
  originalTransactionId: string | null,
  paidAt: Date,
): Promise<Date> {
  if (!originalTransactionId) return paidAt;
  const thisSubscriptionBefore = and(
    eq(billingEvents.provider, "revenuecat"),
    eq(billingEvents.originalTransactionId, originalTransactionId),
    ne(billingEvents.status, "ignored"),
    lte(billingEvents.providerCreatedAt, paidAt),
  );
  const [ended] = await db
    .select({ at: max(billingEvents.providerCreatedAt) })
    .from(billingEvents)
    .where(and(thisSubscriptionBefore, eq(billingEvents.eventType, "EXPIRATION")));
  const [started] = await db
    .select({ at: min(billingEvents.providerCreatedAt) })
    .from(billingEvents)
    .where(
      and(
        thisSubscriptionBefore,
        inArray(billingEvents.eventType, ["INITIAL_PURCHASE", "RENEWAL"]),
        ended?.at ? gt(billingEvents.providerCreatedAt, ended.at) : undefined,
      ),
    );
  return started?.at && started.at < paidAt ? started.at : paidAt;
}

type RevenueCatClaim = { clickId: string; claimedAt: Date | null };

/**
 * The click a payment credits, from the referral attribute and from the app's user id binding,
 * with when the customer took it up and when what the payment pays for was bought. A click taken
 * up after that cannot claim the customer (the ledger refuses it), so an organic subscriber who
 * opens a partner's link later does not hand that partner their renewals. Of the clicks taken up
 * in time, the latest wins (last click); an attribute without a time (older payloads) keeps its
 * precedence.
 */
async function resolveRevenueCatAttribution(
  db: Database,
  event: RevenueCatEvent,
  originalTransactionId: string | null,
  paidAt: Date,
): Promise<{ clickId: string | null; claimedAt: Date | null; purchasedAt: Date }> {
  const attribute = extractRevenueCatReferral(event);
  const bound = await resolveClickIdFromBoundUserIds(db, event);
  const claims: RevenueCatClaim[] = [
    ...(attribute ? [{ clickId: attribute.clickId, claimedAt: attribute.updatedAt }] : []),
    ...(bound ? [{ clickId: bound.clickId, claimedAt: bound.boundAt }] : []),
  ];
  if (claims.length === 0) return { clickId: null, claimedAt: null, purchasedAt: paidAt };

  const purchasedAt =
    event.type === "RENEWAL"
      ? await subscriptionRunStart(db, originalTransactionId, paidAt)
      : paidAt;
  const inTime = (claim: RevenueCatClaim) =>
    !claim.claimedAt || claim.claimedAt.getTime() <= purchasedAt.getTime() + CLICK_CLOCK_SKEW_MS;
  const latestFirst = (a: RevenueCatClaim, b: RevenueCatClaim) =>
    (b.claimedAt?.getTime() ?? Number.POSITIVE_INFINITY) -
    (a.claimedAt?.getTime() ?? Number.POSITIVE_INFINITY);
  const [chosen] = [
    ...claims.filter(inTime).toSorted(latestFirst),
    ...claims.filter((claim) => !inTime(claim)).toSorted(latestFirst),
  ];
  return chosen
    ? { clickId: chosen.clickId, claimedAt: chosen.claimedAt, purchasedAt }
    : { clickId: null, claimedAt: null, purchasedAt };
}

/** A refund event's amount without tax, in minor units of the purchase's currency; 0 if none. */
function refundMinor(event: RevenueCatEvent): number {
  const inPurchased =
    typeof event.price_in_purchased_currency === "number" &&
    Boolean(event.currency && ISO_CURRENCY.test(event.currency));
  const raw = Math.abs(inPurchased ? (event.price_in_purchased_currency ?? 0) : (event.price ?? 0));
  if (raw <= 0) return 0;
  const minor = revenueCatAmountToMinor(
    raw,
    inPurchased && event.currency ? event.currency : "usd",
  );
  const taxShare = Math.min(Math.max(event.tax_percentage ?? 0, 0), 1);
  return minor - Math.round(minor * taxShare);
}

async function translateRevenueCatEvent(input: {
  db: Database;
  eventId: string;
  mode: "sandbox" | "live";
  environment: string;
  event: RevenueCatEvent;
  now: Date;
}): Promise<CanonicalBillingEvent> {
  const { event, eventId, environment } = input;
  const action = classifyRevenueCatEvent(event);
  const transactionId = event.transaction_id ?? null;
  const originalTransactionId = event.original_transaction_id ?? event.original_app_user_id ?? null;

  if (action === "test") {
    return {
      kind: "test",
      provider: "revenuecat",
      eventId,
      eventType: event.type,
      environment,
      extraOutcome: { store: event.store ?? null },
    };
  }

  const isSandbox = isRevenueCatSandboxEvent(event);
  if (input.mode === "live" && isSandbox) {
    return {
      kind: "ignored",
      provider: "revenuecat",
      eventId,
      eventType: event.type,
      environment,
      transactionId,
      originalTransactionId,
      reason: "sandbox_event_in_live_mode",
    };
  }
  if (input.mode === "sandbox" && event.environment === "PRODUCTION" && !isSandbox) {
    return {
      kind: "ignored",
      provider: "revenuecat",
      eventId,
      eventType: event.type,
      environment,
      transactionId,
      originalTransactionId,
      reason: "production_event_in_sandbox_mode",
    };
  }

  if (action === "ignore") {
    return {
      kind: "ignored",
      provider: "revenuecat",
      eventId,
      eventType: event.type,
      environment,
      transactionId,
      originalTransactionId,
      extraOutcome: { eventType: event.type, cancelReason: event.cancel_reason ?? null },
    };
  }

  const occurredAt = event.purchased_at_ms
    ? new Date(event.purchased_at_ms)
    : event.event_timestamp_ms
      ? new Date(event.event_timestamp_ms)
      : input.now;

  if (action === "reversal") {
    // A refund carries its own amount as a negative price; a partial one reverses its share.
    // Without an amount, the whole payment is refunded.
    const refundedMinor = refundMinor(event);
    const isAppStore = event.store === "APP_STORE";
    return {
      kind: "transaction.refunded",
      provider: "revenuecat",
      eventId,
      eventType: event.type,
      environment,
      transactionId,
      originalTransactionId,
      paymentKey: revenueCatPaymentKey(event),
      reason: isAppStore ? "revenuecat_app_store_refund" : "revenuecat_refund",
      ...(isAppStore ? { reversible: true } : {}),
      ...(refundedMinor > 0 ? { refunded: { amountMinor: refundedMinor, incremental: true } } : {}),
    };
  }

  if (action === "refund_reversed") {
    return {
      kind: "transaction.refund_reversed",
      provider: "revenuecat",
      eventId,
      eventType: event.type,
      environment,
      transactionId,
      originalTransactionId,
      paymentKey: revenueCatPaymentKey(event),
    };
  }

  if (action === "subscription_ended") {
    return {
      kind: "subscription.expired",
      provider: "revenuecat",
      eventId,
      eventType: event.type,
      environment,
      transactionId,
      originalTransactionId,
      candidateCustomerKeys: revenueCatCandidateCustomerKeys(event),
      // purchased_at_ms is the start of the last paid period; the subscription ends when it
      // expires.
      endedAt: event.expiration_at_ms
        ? new Date(event.expiration_at_ms)
        : event.event_timestamp_ms
          ? new Date(event.event_timestamp_ms)
          : occurredAt,
    };
  }

  // Earning: INITIAL_PURCHASE / RENEWAL / NON_RENEWING_PURCHASE
  const { clickId, claimedAt, purchasedAt } = await resolveRevenueCatAttribution(
    input.db,
    event,
    originalTransactionId,
    occurredAt,
  );
  const customerEmail = extractRevenueCatCustomerEmail(event);

  const hasPurchasedPrice =
    typeof event.price_in_purchased_currency === "number" &&
    Boolean(event.currency && ISO_CURRENCY.test(event.currency));
  const currency = hasPurchasedPrice && event.currency ? event.currency : "usd";
  const rawAmount = hasPurchasedPrice
    ? (event.price_in_purchased_currency ?? 0)
    : (event.price ?? 0);
  const amountMinor = rawAmount > 0 ? revenueCatAmountToMinor(rawAmount, currency) : 0;
  // RevenueCat reports prices with tax and the share that is tax: commissions leave the tax out
  // (store fees stay in).
  const taxShare = Math.min(Math.max(event.tax_percentage ?? 0, 0), 1);
  const taxMinor = Math.round(amountMinor * taxShare);

  return {
    kind: "transaction.succeeded",
    provider: "revenuecat",
    eventId,
    eventType: event.type,
    environment,
    transactionId: transactionId ?? event.id,
    originalTransactionId: originalTransactionId ?? event.id,
    customerKey: revenueCatCustomerKey(event),
    candidateCustomerKeys: revenueCatCandidateCustomerKeys(event),
    paymentKey: revenueCatPaymentKey(event),
    productId: event.product_id ?? "revenuecat_product",
    amountMinor,
    taxMinor,
    currency,
    occurredAt,
    purchasedAt,
    isOneTime: event.type === "NON_RENEWING_PURCHASE",
    subscriptionExpiresAt: event.expiration_at_ms ? new Date(event.expiration_at_ms) : null,
    attribution: { clickId, customerEmail, boundAt: claimedAt },
    extraOutcome: {
      store: event.store ?? null,
      ...(amountMinor <= 0 ? { periodType: event.period_type ?? null } : {}),
    },
  };
}

/**
 * Inbound webhook handler for RevenueCat (App Store, Play Store, Stripe Web Billing & Test Store).
 */
export async function ingestRevenueCatWebhook(input: {
  request: Request;
  db: Database;
  env: RevenueCatEnv;
  jobs: JobSender;
  now?: () => Date;
}): Promise<Response> {
  const cfg = await readRevenueCatConfig(input.db, input.env);
  if (!cfg.enabled || !cfg.webhookSecret) {
    return errorResponse(503, "not_configured", "RevenueCat billing is not configured");
  }

  if (!verifyRevenueCatAuthHeader(input.request, cfg.webhookSecret)) {
    return errorResponse(401, "invalid_authorization", "Invalid RevenueCat Authorization header");
  }

  let rawBody: string;
  try {
    rawBody = await readBodyText(input.request, MAX_REVENUECAT_WEBHOOK_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return errorResponse(413, "payload_too_large", "Webhook payload too large");
    }
    throw error;
  }

  let event: RevenueCatEvent;
  try {
    event = parseRevenueCatWebhook(rawBody).event;
  } catch (error) {
    if (error instanceof RevenueCatWebhookError) {
      return errorResponse(400, error.code, error.message);
    }
    return errorResponse(400, "invalid_payload", "Failed to parse RevenueCat webhook payload");
  }

  const now = (input.now ?? (() => new Date()))();
  const environment = isRevenueCatSandboxEvent(event)
    ? event.store === "TEST_STORE"
      ? "Test Store"
      : "Sandbox"
    : "Production";

  const canonical = await translateRevenueCatEvent({
    db: input.db,
    eventId: `rc:${event.id}`,
    mode: cfg.mode,
    environment,
    event,
    now,
  });

  const { duplicate, outcome } = await recordAndApplyCanonicalEvent({
    db: input.db,
    jobs: input.jobs,
    authSecret: input.env.AUTH_SECRET,
    event: canonical,
    now,
  });

  if (duplicate) {
    return json({ received: true, duplicate: true, type: event.type });
  }
  return json({ received: true, duplicate: false, type: event.type, outcome });
}
