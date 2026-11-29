import {
  createId,
  decideAttribution,
  isSelfReferral,
  type LedgerEntry,
  planEarning,
  planReversal,
} from "@betterrewards/core";
import {
  classifyRevenueCatEvent,
  extractRevenueCatClickId,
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
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Database, Transaction as Tx } from "../db/index";
import {
  billingProviderEvents,
  clicks,
  commissionEntries,
  commissionEntryItems,
  mobileAttributionTokens,
  partners as partnerTable,
  referrals,
  users,
} from "../db/schema/index";
import { BodyTooLargeError, errorResponse, json, readBodyText } from "../http";
import { type JobSender, QUEUES } from "../queue";
import { recordAudit } from "../services/audit";
import { installCheckClickId, recordAttributionCheck } from "../services/install";
import { loadAttributionPartners, loadPartnerTerms } from "../services/terms";
import { readRevenueCatConfig, type RevenueCatEnv } from "./revenuecat-config";

const MAX_REVENUECAT_WEBHOOK_BYTES = 1024 * 1024;
const ISO_CURRENCY = /^[a-z]{3}$/;

type Outcome = Record<string, unknown> & { result: string };

function entryColumns(entry: LedgerEntry) {
  return {
    id: entry.id,
    partnerId: entry.partnerId,
    referralId: entry.referralId,
    kind: entry.kind,
    amount: entry.amount,
    currency: entry.currency,
    availableAt: entry.availableAt,
    paymentKey: entry.paymentKey,
    reversesEntryId: entry.reversesEntryId,
    createdAt: entry.createdAt,
  };
}

function toLedgerEntry(row: typeof commissionEntries.$inferSelect): LedgerEntry {
  return {
    id: row.id,
    partnerId: row.partnerId,
    referralId: row.referralId,
    kind: row.kind,
    amount: row.amount,
    currency: row.currency,
    state: row.state,
    availableAt: row.availableAt,
    paymentKey: row.paymentKey,
    reversesEntryId: row.reversesEntryId,
    createdAt: row.createdAt,
  };
}

async function resolveClickIdFromBoundUserIds(
  tx: Tx,
  event: RevenueCatEvent,
): Promise<string | null> {
  const ids = [
    ...new Set(
      [event.app_user_id, event.original_app_user_id, ...(event.aliases ?? [])].filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      ),
    ),
  ];
  if (ids.length === 0) return null;
  const [bound] = await tx
    .select({ clickId: mobileAttributionTokens.clickId })
    .from(mobileAttributionTokens)
    .where(inArray(mobileAttributionTokens.externalAccountId, ids))
    .limit(1);
  return bound?.clickId ?? null;
}

async function resolveRevenueCatReferral(
  tx: Tx,
  input: {
    event: RevenueCatEvent;
    occurredAt: Date;
    installCheckId: string | null;
  },
): Promise<{ referral: typeof referrals.$inferSelect | null; decision: string }> {
  const primaryKey = revenueCatCustomerKey(input.event);
  const candidateKeys = revenueCatCandidateCustomerKeys(input.event);

  if (candidateKeys.length > 0) {
    const [existing] = await tx
      .select()
      .from(referrals)
      .where(inArray(referrals.stripeCustomerId, candidateKeys));
    if (existing) return { referral: existing, decision: "existing" };
  }

  const clickId =
    extractRevenueCatClickId(input.event) ??
    (await resolveClickIdFromBoundUserIds(tx, input.event));
  if (!clickId) return { referral: null, decision: "no_signal" };

  if (input.installCheckId && clickId === input.installCheckId) {
    await recordAttributionCheck(tx, input.occurredAt);
    return { referral: null, decision: "install_check" };
  }

  const [click] = await tx
    .select({ clickId: clicks.id, partnerId: clicks.partnerId, createdAt: clicks.createdAt })
    .from(clicks)
    .where(eq(clicks.id, clickId));

  const partners = await loadAttributionPartners(tx, click ? [click.partnerId] : []);
  const customerEmail = extractRevenueCatCustomerEmail(input.event);
  const decision = decideAttribution({
    existingReferral: null,
    promotionCodePartnerId: null,
    click: click ?? null,
    partners,
    occurredAt: input.occurredAt,
  });
  if (decision.kind !== "new") {
    return { referral: null, decision: decision.kind === "none" ? decision.reason : decision.kind };
  }

  // A partner buying through their own link earns nothing on it when RevenueCat provides $email.
  if (customerEmail) {
    const [person] = await tx
      .select({ email: partnerTable.email, accountEmail: users.email })
      .from(partnerTable)
      .leftJoin(users, eq(users.id, partnerTable.userId))
      .where(eq(partnerTable.id, decision.partnerId));
    if (
      person &&
      isSelfReferral(customerEmail, [
        person.email,
        ...(person.accountEmail ? [person.accountEmail] : []),
      ])
    ) {
      await recordAudit(tx, {
        type: "referral.self_blocked",
        subjectType: "partner",
        subjectId: decision.partnerId,
        data: { source: decision.source, provider: "revenuecat" },
      });
      return { referral: null, decision: "self_referral" };
    }
  }

  await tx
    .insert(referrals)
    .values({
      id: createId("ref"),
      partnerId: decision.partnerId,
      stripeCustomerId: primaryKey,
      source: decision.source,
      clickId: decision.clickId,
      promotionCodeId: null,
      subscriptionStatus: "active",
    })
    .onConflictDoNothing({ target: referrals.stripeCustomerId });

  const [created] = await tx
    .select()
    .from(referrals)
    .where(eq(referrals.stripeCustomerId, primaryKey));
  return { referral: created ?? null, decision: `new_${decision.source}` };
}

async function applyRevenueCatReversal(
  db: Database,
  input: {
    eventId: string;
    paymentKey: string;
    reason: string;
    now: Date;
  },
): Promise<Outcome> {
  return db.transaction(async (tx) => {
    const [earning] = await tx
      .select()
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.kind, "earning"),
          eq(commissionEntries.paymentKey, input.paymentKey),
        ),
      )
      .for("update");
    if (!earning) return { result: "skipped", reason: "no_earning_for_payment" };

    const reversals = await tx
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.reversesEntryId, earning.id));

    const chargeAmount = earning.commissionableRevenue ?? earning.amount;
    const plan = planReversal({
      earning: toLedgerEntry(earning),
      existingReversals: reversals.map(toLedgerEntry),
      chargeAmount,
      reversedAmount: chargeAmount,
      now: input.now,
    });
    if (plan.action === "none") {
      return { result: "skipped", reason: plan.reason, entryId: earning.id };
    }
    if (plan.action === "reverse") {
      await tx.insert(commissionEntries).values({
        ...entryColumns(plan.entry),
        programId: earning.programId,
        stripeEventId: input.eventId,
      });
      return { result: "reversed", entryId: plan.entry.id, amount: plan.entry.amount };
    }

    await tx
      .update(commissionEntries)
      .set({ state: "void", voidReason: input.reason })
      .where(
        and(inArray(commissionEntries.id, plan.entryIds), eq(commissionEntries.state, "pending")),
      );
    return { result: "voided", entryIds: plan.entryIds };
  });
}

async function dispatchRevenueCatEvent(input: {
  db: Database;
  jobs: JobSender;
  authSecret: string;
  eventId: string;
  mode: "sandbox" | "live";
  event: RevenueCatEvent;
  now: Date;
}): Promise<Outcome> {
  const { event } = input;
  const action = classifyRevenueCatEvent(event);

  if (action === "test") {
    return { result: "test_received", store: event.store ?? null };
  }

  const isSandbox = isRevenueCatSandboxEvent(event);
  if (input.mode === "live" && isSandbox) {
    return { result: "ignored", reason: "sandbox_event_in_live_mode" };
  }
  if (input.mode === "sandbox" && event.environment === "PRODUCTION" && !isSandbox) {
    return { result: "ignored", reason: "production_event_in_sandbox_mode" };
  }

  if (action === "ignore") {
    return { result: "ignored", eventType: event.type, cancelReason: event.cancel_reason ?? null };
  }

  const occurredAt = event.purchased_at_ms
    ? new Date(event.purchased_at_ms)
    : event.event_timestamp_ms
      ? new Date(event.event_timestamp_ms)
      : input.now;

  if (action === "reversal") {
    return applyRevenueCatReversal(input.db, {
      eventId: input.eventId,
      paymentKey: revenueCatPaymentKey(event),
      reason: "revenuecat_refund",
      now: input.now,
    });
  }

  if (action === "subscription_ended") {
    const candidateKeys = revenueCatCandidateCustomerKeys(event);
    if (candidateKeys.length === 0) {
      return { result: "skipped", reason: "customer_not_referred" };
    }
    const updated = await input.db
      .update(referrals)
      .set({ subscriptionStatus: "expired", subscriptionEndedAt: occurredAt })
      .where(inArray(referrals.stripeCustomerId, candidateKeys))
      .returning({ id: referrals.id });
    return updated.length > 0
      ? { result: "subscription_ended", referralId: updated[0]?.id }
      : { result: "skipped", reason: "customer_not_referred" };
  }

  // Earning: INITIAL_PURCHASE / RENEWAL / NON_RENEWING_PURCHASE
  const outcome = await input.db.transaction(async (tx) => {
    const { referral, decision } = await resolveRevenueCatReferral(tx, {
      event,
      occurredAt,
      installCheckId: installCheckClickId(input.authSecret),
    });
    if (!referral) return { result: "unattributed", reason: decision };

    // Prefer native purchased currency; fall back to USD-normalized price when needed.
    const hasPurchasedPrice =
      typeof event.price_in_purchased_currency === "number" &&
      Boolean(event.currency && ISO_CURRENCY.test(event.currency));
    const currency = hasPurchasedPrice && event.currency ? event.currency : "usd";
    const rawAmount = hasPurchasedPrice
      ? (event.price_in_purchased_currency ?? 0)
      : (event.price ?? 0);
    const amountMinor = rawAmount > 0 ? revenueCatAmountToMinor(rawAmount, currency) : 0;

    if (amountMinor <= 0 || !ISO_CURRENCY.test(currency)) {
      return {
        result: "skipped",
        reason: "nothing_paid",
        referralId: referral.id,
        decision,
        periodType: event.period_type ?? null,
      };
    }

    const terms = await loadPartnerTerms(tx, referral.partnerId);
    if (!terms) return { result: "skipped", reason: "partner_missing", referralId: referral.id };

    const [first] = await tx
      .select({ createdAt: commissionEntries.createdAt })
      .from(commissionEntries)
      .where(
        and(eq(commissionEntries.referralId, referral.id), eq(commissionEntries.kind, "earning")),
      )
      .orderBy(asc(commissionEntries.createdAt))
      .limit(1);

    const productId = event.product_id ?? "revenuecat_product";
    const plan = planEarning({
      payment: {
        paymentKey: revenueCatPaymentKey(event),
        currency,
        occurredAt,
        lineItems: [{ amount: amountMinor, taxAmount: 0, stripeProductId: productId }],
      },
      partnerId: terms.partnerId,
      partnerStatus: terms.status,
      referralId: referral.id,
      firstEarnedAt: first?.createdAt,
      program: terms.program,
      override: terms.override,
      now: input.now,
    });
    if (plan.action === "skip") {
      return { result: "skipped", reason: plan.reason, referralId: referral.id, decision };
    }

    const inserted = await tx
      .insert(commissionEntries)
      .values({
        ...entryColumns(plan.entry),
        programId: terms.programId,
        commissionableRevenue: plan.commissionableRevenue,
        stripeEventId: input.eventId,
      })
      .onConflictDoNothing()
      .returning({ id: commissionEntries.id });
    if (inserted.length === 0) {
      return { result: "skipped", reason: "already_earned", referralId: referral.id, decision };
    }

    const eligible = new Set(terms.program.eligibleStripeProductIds);
    await tx.insert(commissionEntryItems).values({
      entryId: plan.entry.id,
      position: 0,
      stripeProductId: productId,
      amount: amountMinor,
      eligible: eligible.size === 0 || eligible.has(productId),
    });

    return {
      result: "earned",
      entryId: plan.entry.id,
      amount: plan.entry.amount,
      currency: plan.entry.currency,
      store: event.store ?? null,
      referralId: referral.id,
      decision,
    };
  });

  if (outcome.result === "earned" && typeof outcome.entryId === "string") {
    await input.jobs.send(
      QUEUES.notification,
      { type: "commission_earned", entryId: outcome.entryId },
      { singletonKey: `earned:${outcome.entryId}` },
    );
  }

  return outcome;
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

  const eventId = `rc:${event.id}`;
  const environment = isRevenueCatSandboxEvent(event)
    ? event.store === "TEST_STORE"
      ? "Test Store"
      : "Sandbox"
    : "Production";

  const inserted = await input.db
    .insert(billingProviderEvents)
    .values({
      id: eventId,
      provider: "revenuecat",
      eventType: event.type,
      environment,
      transactionId: event.transaction_id ?? null,
      originalTransactionId: event.original_transaction_id ?? event.original_app_user_id ?? null,
      status: "received",
    })
    .onConflictDoNothing({ target: billingProviderEvents.id })
    .returning({ id: billingProviderEvents.id });

  if (inserted.length === 0) {
    return json({ received: true, duplicate: true, type: event.type });
  }

  const now = (input.now ?? (() => new Date()))();
  try {
    const outcome = await dispatchRevenueCatEvent({
      db: input.db,
      jobs: input.jobs,
      authSecret: input.env.AUTH_SECRET,
      eventId,
      mode: cfg.mode,
      event,
      now,
    });
    await input.db
      .update(billingProviderEvents)
      .set({
        status: outcome.result === "ignored" ? "ignored" : "processed",
        outcome,
        error: null,
        processedAt: now,
      })
      .where(eq(billingProviderEvents.id, eventId));
    return json({ received: true, duplicate: false, type: event.type, outcome });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await input.db
      .update(billingProviderEvents)
      .set({ status: "failed", error: message })
      .where(eq(billingProviderEvents.id, eventId));
    throw error;
  }
}
