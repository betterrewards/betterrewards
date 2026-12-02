import {
  classifyStripeEventType,
  createId,
  decideAttribution,
  isSelfReferral,
  type LedgerEntry,
  type NormalizedPayment,
  planEarning,
  planReversal,
} from "@betterrewards/core";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type Stripe from "stripe";
import type { Database, Transaction as Tx } from "../db/index";
import {
  clicks,
  commissionEntries,
  commissionEntryItems,
  partners as partnerTable,
  promotionCodes,
  referrals,
  stripeEvents,
  users,
} from "../db/schema/index";
import { recordAudit } from "../services/audit";
import { recordAttributionCheck } from "../services/install";
import { loadAttributionPartners, loadPartnerTerms } from "../services/terms";
import type { StripeGateway } from "./gateway";
import { promotionCodeIdsFromDiscounts } from "./gateway";
import {
  type ChargePayload,
  type CheckoutSessionPayload,
  clickIdFromSignals,
  type DisputePayload,
  type InvoicePayload,
  invoiceLineToRevenue,
  type PaymentIntentPayload,
  type RefundPayload,
  type SubscriptionPayload,
  stripeIdOf,
} from "./normalize";

export type ProcessDeps = {
  db: Database;
  /** Null when STRIPE_API_KEY is not configured; events needing API reads then fail and retry. */
  gateway: StripeGateway | null;
  now: () => Date;
  /** The install check's test click id: a payment carrying it proves checkout passes clicks. */
  installCheckClickId?: string | null;
};

type Outcome = Record<string, unknown> & { result: string };

class NotConfiguredError extends Error {}

/** How long a refund/dispute for a referred customer waits for its payment to be recorded. */
const RETRY_UNMATCHED_MS = 24 * 60 * 60 * 1000;

/**
 * How long a refund/dispute for a customer with no referral yet waits. Stripe does not order
 * events, so a dispute or refund can arrive before the first payment's event that creates the
 * referral (a real test-mode dispute beats its invoice.paid by a second). Past this window the
 * customer is taken as not referred.
 */
const RETRY_UNREFERRED_MS = 15 * 60 * 1000;

function requireGateway(deps: ProcessDeps): StripeGateway {
  if (!deps.gateway) throw new NotConfiguredError("STRIPE_API_KEY is not configured");
  return deps.gateway;
}

/**
 * Processes one recorded Stripe event (worker job). Safe to run more than once: finished
 * events are skipped, earnings are unique per payment, reversals are cumulative.
 * On success the stored payload is cleared so no Stripe customer data is retained.
 */
export async function processStripeEvent(deps: ProcessDeps, eventId: string): Promise<Outcome> {
  const [row] = await deps.db.select().from(stripeEvents).where(eq(stripeEvents.id, eventId));
  if (!row) return { result: "unknown_event" };
  if (row.status === "processed" || row.status === "ignored") return { result: "already_done" };
  const event = row.payload as Stripe.Event | null;
  if (!event) return { result: "no_payload" };

  try {
    const outcome = await dispatch(deps, event);
    await deps.db
      .update(stripeEvents)
      .set({
        status: outcome.result === "ignored" ? "ignored" : "processed",
        outcome,
        error: null,
        payload: null,
        processedAt: deps.now(),
      })
      .where(eq(stripeEvents.id, eventId));
    return outcome;
  } catch (error) {
    await deps.db
      .update(stripeEvents)
      .set({ status: "failed", error: error instanceof Error ? error.message : String(error) })
      .where(eq(stripeEvents.id, eventId));
    throw error;
  }
}

async function dispatch(deps: ProcessDeps, event: Stripe.Event): Promise<Outcome> {
  const object = event.data.object as unknown;
  const occurredAt = new Date(event.created * 1000);
  switch (classifyStripeEventType(event.type)) {
    case "checkout_completed":
      return handleCheckout(deps, event.id, object as CheckoutSessionPayload, occurredAt);
    case "invoice_paid":
      return handleInvoicePaid(deps, event.id, object as InvoicePayload, occurredAt);
    case "payment_intent_succeeded":
      return handlePaymentIntentSucceeded(
        deps,
        event.id,
        object as PaymentIntentPayload,
        occurredAt,
      );
    case "charge_refunded": {
      const charge = object as ChargePayload;
      return applyReversal(deps, {
        eventId: event.id,
        occurredAt,
        customerId: stripeIdOf(charge.customer),
        paymentIntentId: stripeIdOf(charge.payment_intent),
        chargeAmount: charge.amount,
        reversedAmount: charge.amount_refunded,
        reason: "refund",
      });
    }
    case "refund_updated":
      return handleRefundUpdated(deps, object as RefundPayload);
    case "dispute_created": {
      const dispute = object as DisputePayload;
      const chargeId = stripeIdOf(dispute.charge);
      if (!chargeId) return { result: "skipped", reason: "dispute_without_charge" };
      const charge = await requireGateway(deps).getCharge(chargeId);
      return applyReversal(deps, {
        eventId: event.id,
        occurredAt,
        customerId: charge.customerId,
        paymentIntentId: stripeIdOf(dispute.payment_intent) ?? charge.paymentIntentId,
        chargeAmount: charge.amount,
        reversedAmount: Math.min(charge.amount, charge.amountRefunded + dispute.amount),
        reason: "dispute",
      });
    }
    case "dispute_closed":
      return handleDisputeClosed(deps, object as DisputePayload, occurredAt);
    case "subscription_updated":
    case "subscription_deleted":
      return handleSubscription(deps, object as SubscriptionPayload, event.type);
    default:
      return { result: "ignored" };
  }
}

// ---------------------------------------------------------------------------------------------
// Attribution

type Signals = {
  clickId: string | null;
  promotionCodeIds: string[];
  /** Compared with the partner's email; never stored. */
  customerEmail?: string | null;
};

async function resolveReferral(
  tx: Tx,
  input: {
    customerKey: string;
    signals: () => Promise<Signals>;
    occurredAt: Date;
    installCheckClickId?: string | null;
  },
): Promise<{ referral: typeof referrals.$inferSelect | null; decision: string }> {
  const [existing] = await tx
    .select()
    .from(referrals)
    .where(eq(referrals.stripeCustomerId, input.customerKey))
    .for("update");
  if (existing) return { referral: existing, decision: "existing" };

  const signals = await input.signals();
  // The owner's own test purchase: proves the integration, credits nobody.
  if (input.installCheckClickId && signals.clickId === input.installCheckClickId) {
    await recordAttributionCheck(tx, input.occurredAt);
    return { referral: null, decision: "install_check" };
  }
  const [promo] = signals.promotionCodeIds.length
    ? await tx
        .select({ id: promotionCodes.id, partnerId: promotionCodes.partnerId })
        .from(promotionCodes)
        .where(
          and(
            inArray(promotionCodes.stripePromotionCodeId, signals.promotionCodeIds),
            eq(promotionCodes.active, true),
          ),
        )
    : [];
  const [click] = signals.clickId
    ? await tx
        .select({ clickId: clicks.id, partnerId: clicks.partnerId, createdAt: clicks.createdAt })
        .from(clicks)
        .where(eq(clicks.id, signals.clickId))
    : [];

  const partners = await loadAttributionPartners(
    tx,
    [promo?.partnerId, click?.partnerId].filter((id): id is string => Boolean(id)),
  );
  const decision = decideAttribution({
    existingReferral: null,
    promotionCodePartnerId: promo?.partnerId ?? null,
    click: click ?? null,
    partners,
    occurredAt: input.occurredAt,
  });
  if (decision.kind !== "new") {
    return { referral: null, decision: decision.kind === "none" ? decision.reason : decision.kind };
  }

  // A partner buying through their own link or code earns nothing on it.
  const [person] = await tx
    .select({ email: partnerTable.email, accountEmail: users.email })
    .from(partnerTable)
    .leftJoin(users, eq(users.id, partnerTable.userId))
    .where(eq(partnerTable.id, decision.partnerId));
  if (
    person &&
    isSelfReferral(signals.customerEmail, [
      person.email,
      ...(person.accountEmail ? [person.accountEmail] : []),
    ])
  ) {
    await recordAudit(tx, {
      type: "referral.self_blocked",
      subjectType: "partner",
      subjectId: decision.partnerId,
      data: { source: decision.source },
    });
    return { referral: null, decision: "self_referral" };
  }

  await tx
    .insert(referrals)
    .values({
      id: createId("ref"),
      partnerId: decision.partnerId,
      stripeCustomerId: input.customerKey,
      source: decision.source,
      clickId: decision.clickId,
      promotionCodeId: decision.source === "promotion_code" ? (promo?.id ?? null) : null,
    })
    .onConflictDoNothing({ target: referrals.stripeCustomerId });
  const [created] = await tx
    .select()
    .from(referrals)
    .where(eq(referrals.stripeCustomerId, input.customerKey))
    .for("update");
  return { referral: created ?? null, decision: `new_${decision.source}` };
}

// ---------------------------------------------------------------------------------------------
// Earnings

function stripePaymentKeys(paymentKey: string): string[] {
  return paymentKey.startsWith("pi_") ? [paymentKey, `rc:${paymentKey}`] : [paymentKey];
}

async function lockStripePayment(tx: Tx, paymentKey: string): Promise<void> {
  if (!paymentKey.startsWith("pi_")) return;
  const lockKey = `store:${paymentKey}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
}

async function recordEarning(
  deps: ProcessDeps,
  tx: Tx,
  input: {
    referral: typeof referrals.$inferSelect;
    payment: NormalizedPayment;
    eventId: string;
  },
): Promise<Outcome> {
  const terms = await loadPartnerTerms(tx, input.referral.partnerId);
  if (!terms) return { result: "skipped", reason: "partner_missing" };

  const [first] = await tx
    .select({ createdAt: commissionEntries.createdAt })
    .from(commissionEntries)
    .where(
      and(
        eq(commissionEntries.referralId, input.referral.id),
        eq(commissionEntries.kind, "earning"),
        ne(commissionEntries.state, "void"),
      ),
    )
    .orderBy(asc(commissionEntries.createdAt))
    .limit(1);

  const plan = planEarning({
    payment: input.payment,
    partnerId: terms.partnerId,
    partnerStatus: terms.status,
    referralId: input.referral.id,
    firstEarnedAt: first?.createdAt,
    program: terms.program,
    override: terms.override,
    now: deps.now(),
  });
  if (plan.action === "skip") return { result: "skipped", reason: plan.reason };

  await lockStripePayment(tx, input.payment.paymentKey);
  const rcKey = input.payment.paymentKey.startsWith("pi_")
    ? `rc:${input.payment.paymentKey}`
    : null;
  if (rcKey) {
    const [other] = await tx
      .select({ id: commissionEntries.id, paymentKey: commissionEntries.paymentKey })
      .from(commissionEntries)
      .where(and(eq(commissionEntries.kind, "earning"), eq(commissionEntries.paymentKey, rcKey)));
    if (other) {
      return {
        result: "skipped",
        reason: "earned_through_another_integration",
        entryId: other.id,
        paymentKey: other.paymentKey,
      };
    }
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
  if (inserted.length === 0) return { result: "skipped", reason: "already_earned" };
  const eligible = new Set(terms.program.eligibleStripeProductIds);
  if (input.payment.lineItems.length > 0) {
    await tx.insert(commissionEntryItems).values(
      input.payment.lineItems.map((line, position) => ({
        entryId: plan.entry.id,
        position,
        stripeProductId: line.stripeProductId ?? null,
        amount: Math.max(0, line.amount - line.taxAmount),
        eligible:
          eligible.size === 0 || line.stripeProductId == null || eligible.has(line.stripeProductId),
      })),
    );
  }
  return { result: "earned", entryId: plan.entry.id, amount: plan.entry.amount };
}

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

// ---------------------------------------------------------------------------------------------
// Handlers

async function handleCheckout(
  deps: ProcessDeps,
  eventId: string,
  session: CheckoutSessionPayload,
  occurredAt: Date,
): Promise<Outcome> {
  // Guest payments have no Stripe customer; they are keyed by the session (no renewals).
  const customerId = stripeIdOf(session.customer);
  const customerKey = customerId ?? `guest:${session.id}`;
  const sessionClickId = clickIdFromSignals({
    clientReferenceId: session.client_reference_id,
    metadata: session.metadata,
  });
  const signals = async (): Promise<Signals> => {
    // Fall back to metadata.betterrewards_referral stored on the Stripe Customer at signup when the
    // Checkout Session itself does not carry a click id (e.g. cookie expired or cross-device).
    const customerMetadata =
      !sessionClickId && customerId && deps.gateway?.getCustomerMetadata
        ? await deps.gateway.getCustomerMetadata(customerId)
        : null;
    return {
      clickId:
        sessionClickId ??
        (customerMetadata ? clickIdFromSignals({ metadata: customerMetadata }) : null),
      promotionCodeIds: promotionCodeIdsFromDiscounts(session.discounts),
      customerEmail: session.customer_details?.email ?? session.customer_email ?? null,
    };
  };

  // One-time payments are commissioned from the session. Subscription payments are
  // commissioned from invoice.paid, which Stripe sends for the first invoice as well.
  const paymentIntentId = stripeIdOf(session.payment_intent);
  const isPaidOneTime =
    session.mode === "payment" && session.payment_status === "paid" && paymentIntentId !== null;
  const gateway = isPaidOneTime ? requireGateway(deps) : null;
  const lineItems =
    isPaidOneTime && gateway && paymentIntentId
      ? await gateway.listCheckoutLineItems(session.id)
      : null;

  return deps.db.transaction(async (tx) => {
    const { referral, decision } = await resolveReferral(tx, {
      customerKey,
      signals,
      occurredAt,
      installCheckClickId: deps.installCheckClickId,
    });
    if (!referral) return { result: "unattributed", reason: decision };
    if (!isPaidOneTime || !lineItems || !paymentIntentId || !session.currency) {
      return { result: "attributed", referralId: referral.id, decision };
    }
    const earning = await recordEarning(deps, tx, {
      referral,
      eventId,
      payment: { paymentKey: paymentIntentId, currency: session.currency, occurredAt, lineItems },
    });
    return { ...earning, referralId: referral.id, decision };
  });
}

async function handleInvoicePaid(
  deps: ProcessDeps,
  eventId: string,
  invoice: InvoicePayload,
  occurredAt: Date,
): Promise<Outcome> {
  const customerId = stripeIdOf(invoice.customer);
  if (!customerId) return { result: "skipped", reason: "no_customer" };
  if (invoice.amount_paid <= 0) return { result: "skipped", reason: "nothing_paid" };

  const gateway = requireGateway(deps);
  const subscriptionId = stripeIdOf(invoice.parent?.subscription_details?.subscription);
  const rawLineItems = invoice.lines.has_more
    ? await gateway.listInvoiceLines(invoice.id)
    : invoice.lines.data.map(invoiceLineToRevenue);
  const netLineTotal = rawLineItems.reduce((sum, line) => sum + (line.amount - line.taxAmount), 0);
  // If a customer credit balance offset part of the invoice, scale line items to what was paid.
  const lineItems =
    netLineTotal > invoice.amount_paid
      ? rawLineItems.map((line) => ({
          ...line,
          amount: Math.floor((line.amount * invoice.amount_paid) / netLineTotal),
          taxAmount: Math.floor((line.taxAmount * invoice.amount_paid) / netLineTotal),
        }))
      : rawLineItems;
  const paymentIntentId = await gateway.getInvoicePaymentIntentId(invoice.id);
  const paymentKey = paymentIntentId ?? `invoice:${invoice.id}`;
  const paidAt = invoice.status_transitions?.paid_at;

  // Attribution signals are only fetched when the customer has no referral yet: the customer's
  // metadata (SDK at signup), the Checkout Session that created the subscription (it may be
  // processed after this invoice), and promotion codes on the invoice.
  const signals = async (): Promise<Signals> => {
    const [metadata, session, invoiceCodes] = await Promise.all([
      gateway.getCustomerMetadata(customerId),
      subscriptionId ? gateway.findCheckoutSessionForSubscription(subscriptionId) : null,
      gateway.getInvoicePromotionCodeIds(invoice.id),
    ]);
    return {
      clickId: (session ? clickIdFromSignals(session) : null) ?? clickIdFromSignals({ metadata }),
      promotionCodeIds: [...(session?.promotionCodeIds ?? []), ...invoiceCodes],
      customerEmail: invoice.customer_email ?? null,
    };
  };

  return deps.db.transaction(async (tx) => {
    const { referral, decision } = await resolveReferral(tx, {
      customerKey: customerId,
      signals,
      occurredAt,
      installCheckClickId: deps.installCheckClickId,
    });
    if (!referral) return { result: "unattributed", reason: decision };
    const earning = await recordEarning(deps, tx, {
      referral,
      eventId,
      // Kept in the currency the customer paid in; reports convert for display only.
      payment: {
        paymentKey,
        currency: invoice.currency,
        occurredAt: paidAt ? new Date(paidAt * 1000) : occurredAt,
        lineItems,
      },
    });
    return { ...earning, referralId: referral.id, decision };
  });
}

/**
 * Handles standalone PaymentIntents (e.g. Stripe Elements or direct `stripe.paymentIntents.create`).
 * PaymentIntents belonging to a Checkout Session or Stripe Invoice are skipped so they continue
 * to be commissioned with exact line items, taxes and discounts by `checkout.session.completed`
 * or `invoice.paid`.
 */
async function handlePaymentIntentSucceeded(
  deps: ProcessDeps,
  eventId: string,
  pi: PaymentIntentPayload,
  occurredAt: Date,
): Promise<Outcome> {
  if (stripeIdOf(pi.invoice)) return { result: "skipped", reason: "handled_by_invoice" };
  const amount = pi.amount_received && pi.amount_received > 0 ? pi.amount_received : pi.amount;
  if (amount <= 0) return { result: "skipped", reason: "nothing_paid" };

  const gateway = requireGateway(deps);
  const [fromCheckout, fromInvoice] = await Promise.all([
    gateway.hasCheckoutSessionForPaymentIntent?.(pi.id) ?? Promise.resolve(false),
    gateway.hasInvoiceForPaymentIntent?.(pi.id) ?? Promise.resolve(false),
  ]);
  if (fromCheckout) return { result: "skipped", reason: "handled_by_checkout" };
  if (fromInvoice) return { result: "skipped", reason: "handled_by_invoice" };

  const customerId = stripeIdOf(pi.customer);
  const customerKey = customerId ?? `guest:${pi.id}`;
  const piClickId = clickIdFromSignals({ metadata: pi.metadata });

  const signals = async (): Promise<Signals> => {
    const [customerMetadata, customerEmail] = await Promise.all([
      !piClickId && customerId ? gateway.getCustomerMetadata(customerId) : Promise.resolve(null),
      !pi.receipt_email && customerId && gateway.getCustomerEmail
        ? gateway.getCustomerEmail(customerId)
        : Promise.resolve(null),
    ]);
    return {
      clickId:
        piClickId ?? (customerMetadata ? clickIdFromSignals({ metadata: customerMetadata }) : null),
      promotionCodeIds: [],
      customerEmail: pi.receipt_email ?? customerEmail ?? null,
    };
  };

  const productId = pi.metadata?.br_product_id?.trim() || null;
  const lineItems = [{ amount, taxAmount: 0, stripeProductId: productId }];

  return deps.db.transaction(async (tx) => {
    const { referral, decision } = await resolveReferral(tx, {
      customerKey,
      signals,
      occurredAt,
      installCheckClickId: deps.installCheckClickId,
    });
    if (!referral) return { result: "unattributed", reason: decision };
    const earning = await recordEarning(deps, tx, {
      referral,
      eventId,
      payment: { paymentKey: pi.id, currency: pi.currency, occurredAt, lineItems },
    });
    return { ...earning, referralId: referral.id, decision };
  });
}

async function applyReversal(
  deps: ProcessDeps,
  input: {
    eventId: string;
    occurredAt: Date;
    customerId: string | null;
    paymentIntentId: string | null;
    chargeAmount: number;
    reversedAmount: number;
    reason: "refund" | "dispute";
  },
): Promise<Outcome> {
  if (!input.paymentIntentId) return { result: "skipped", reason: "no_payment_intent" };
  const paymentIntentId = input.paymentIntentId;

  return deps.db.transaction(async (tx) => {
    await lockStripePayment(tx, paymentIntentId);
    // Lock the earning so concurrent refund/dispute events append reversals one at a time.
    const [earning] = await tx
      .select()
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.kind, "earning"),
          inArray(commissionEntries.paymentKey, stripePaymentKeys(paymentIntentId)),
        ),
      )
      .for("update");
    if (!earning) {
      // Stripe does not guarantee order: a refund can arrive before the payment's event has
      // been processed. For a referred customer, fail so the job is retried (for a day);
      // for anyone else (including guest payments) wait briefly before skipping.
      const [referral] = input.customerId
        ? await tx
            .select({ id: referrals.id })
            .from(referrals)
            .where(eq(referrals.stripeCustomerId, input.customerId))
        : [];
      const age = deps.now().getTime() - input.occurredAt.getTime();
      const waiting = referral ? age < RETRY_UNMATCHED_MS : age < RETRY_UNREFERRED_MS;
      if (waiting) throw new Error("No commission recorded for this payment yet; retrying");
      return { result: "skipped", reason: "no_earning_for_payment" };
    }

    const reversals = await tx
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.reversesEntryId, earning.id));

    const plan = planReversal({
      earning: toLedgerEntry(earning),
      existingReversals: reversals.map(toLedgerEntry),
      chargeAmount: input.chargeAmount,
      reversedAmount: input.reversedAmount,
      now: deps.now(),
      // Never void: a dispute can still be won and a refund can still fail, and a void entry
      // never comes back. A won dispute or a failed refund voids its reversal instead.
      voidWhenFull: false,
    });

    if (plan.action === "none")
      return { result: "skipped", reason: plan.reason, entryId: earning.id };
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

/**
 * A dispute the merchant won (or an inquiry closed without a chargeback) gives the money back, so
 * the commission comes back too: the reversals the dispute appended are voided, also once
 * approved (but not once paid out). Refunds of the charge are then applied again, since the
 * dispute's reversal had covered them.
 */
async function handleDisputeClosed(
  deps: ProcessDeps,
  dispute: DisputePayload,
  occurredAt: Date,
): Promise<Outcome> {
  if (dispute.status !== "won" && dispute.status !== "warning_closed") {
    return { result: "skipped", reason: `dispute_${dispute.status ?? "closed"}` };
  }
  const chargeId = stripeIdOf(dispute.charge);
  if (!chargeId) return { result: "skipped", reason: "dispute_without_charge" };
  const charge = await requireGateway(deps).getCharge(chargeId);
  const paymentIntentId = stripeIdOf(dispute.payment_intent) ?? charge.paymentIntentId;
  if (!paymentIntentId) return { result: "skipped", reason: "no_payment_intent" };

  return deps.db.transaction(async (tx) => {
    const opened = await tx
      .select({ id: stripeEvents.id, status: stripeEvents.status })
      .from(stripeEvents)
      .where(
        and(eq(stripeEvents.objectId, dispute.id), eq(stripeEvents.type, "charge.dispute.created")),
      );
    if (!opened.some((event) => event.status === "processed")) {
      // Stripe does not order events: wait for the dispute's opening to be processed first.
      const age = deps.now().getTime() - occurredAt.getTime();
      if (age < RETRY_UNMATCHED_MS) {
        throw new Error("The dispute's opening is not processed yet; retrying");
      }
      return { result: "skipped", reason: "dispute_not_recorded" };
    }
    const [earning] = await tx
      .select()
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.kind, "earning"),
          inArray(commissionEntries.paymentKey, stripePaymentKeys(paymentIntentId)),
        ),
      )
      .for("update");
    if (!earning) return { result: "skipped", reason: "no_earning_for_payment" };

    const openedIds = new Set(opened.map((event) => event.id));
    const disputeReversals = (
      await tx
        .select()
        .from(commissionEntries)
        .where(eq(commissionEntries.reversesEntryId, earning.id))
    ).filter(
      (entry) =>
        (entry.state === "pending" || entry.state === "approved") &&
        entry.stripeEventId !== null &&
        openedIds.has(entry.stripeEventId),
    );
    if (disputeReversals.length === 0) {
      return { result: "skipped", reason: "nothing_to_restore", entryId: earning.id };
    }
    const ids = disputeReversals.map((entry) => entry.id);
    await tx
      .update(commissionEntries)
      .set({ state: "void", voidReason: "dispute_won" })
      .where(
        and(
          inArray(commissionEntries.id, ids),
          inArray(commissionEntries.state, ["pending", "approved"]),
        ),
      );

    // Refunds stand: apply what the charge has refunded so far (while the earning is pending).
    const liveReversals = await tx
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.reversesEntryId, earning.id));
    const refunds = planReversal({
      earning: toLedgerEntry(earning),
      existingReversals: liveReversals.map(toLedgerEntry),
      chargeAmount: charge.amount,
      reversedAmount: charge.amountRefunded,
      now: deps.now(),
      voidWhenFull: false,
    });
    if (refunds.action === "reverse") {
      await tx.insert(commissionEntries).values({
        ...entryColumns(refunds.entry),
        programId: earning.programId,
        stripeEventId: null,
      });
    } else if (refunds.action === "void") {
      await tx
        .update(commissionEntries)
        .set({ state: "void", voidReason: "refund" })
        .where(
          and(
            inArray(commissionEntries.id, refunds.entryIds),
            eq(commissionEntries.state, "pending"),
          ),
        );
    }
    return {
      result: "restored",
      entryId: earning.id,
      voidedReversals: ids,
      refunds: refunds.action,
    };
  });
}

/**
 * A refund that failed (the money could not reach the customer) or was cancelled gives the money
 * back, so the commission comes back too: the refund reversals no longer covered by what the
 * charge still has refunded are voided (the one matching this refund's share first, then the
 * newest), also once approved (but not once paid
 * out). While the earning is pending, any remaining difference is reversed again.
 */
async function handleRefundUpdated(deps: ProcessDeps, refund: RefundPayload): Promise<Outcome> {
  if (refund.status !== "failed" && refund.status !== "canceled") {
    return { result: "skipped", reason: `refund_${refund.status ?? "updated"}` };
  }
  const chargeId = stripeIdOf(refund.charge);
  if (!chargeId) return { result: "skipped", reason: "refund_without_charge" };
  const charge = await requireGateway(deps).getCharge(chargeId);
  const paymentIntentId = stripeIdOf(refund.payment_intent) ?? charge.paymentIntentId;
  if (!paymentIntentId) return { result: "skipped", reason: "no_payment_intent" };

  return deps.db.transaction(async (tx) => {
    const [earning] = await tx
      .select()
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.kind, "earning"),
          inArray(commissionEntries.paymentKey, stripePaymentKeys(paymentIntentId)),
        ),
      )
      .for("update");
    if (!earning) return { result: "skipped", reason: "no_earning_for_payment" };
    if (earning.state === "void") {
      return { result: "skipped", reason: "already_void", entryId: earning.id };
    }

    const reversals = await tx
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.reversesEntryId, earning.id));
    const sourceIds = reversals.flatMap((entry) =>
      entry.stripeEventId ? [entry.stripeEventId] : [],
    );
    const disputeEventIds = new Set(
      sourceIds.length === 0
        ? []
        : (
            await tx
              .select({ id: stripeEvents.id })
              .from(stripeEvents)
              .where(
                and(
                  inArray(stripeEvents.id, sourceIds),
                  eq(stripeEvents.type, "charge.dispute.created"),
                ),
              )
          ).map((event) => event.id),
    );
    const share =
      charge.amount > 0 ? Math.round((earning.amount * refund.amount) / charge.amount) : 0;
    // Refund reversals still counted (a dispute's own reversals are left to the dispute).
    const refundReversals = reversals
      .filter(
        (entry) =>
          (entry.state === "pending" || entry.state === "approved") &&
          !(entry.stripeEventId && disputeEventIds.has(entry.stripeEventId)),
      )
      // The reversal of this refund's own share first, then the newest.
      .toSorted(
        (a, b) =>
          Number(-a.amount !== share) - Number(-b.amount !== share) ||
          b.createdAt.getTime() - a.createdAt.getTime(),
      );
    const fraction =
      charge.amount > 0 ? Math.min(1, Math.max(0, charge.amountRefunded / charge.amount)) : 1;
    const target = Math.round(earning.amount * fraction);
    let reversed = refundReversals.reduce((sum, entry) => sum - entry.amount, 0);
    const voided: string[] = [];
    for (const entry of refundReversals) {
      if (reversed + entry.amount < target) continue;
      voided.push(entry.id);
      reversed += entry.amount;
    }
    if (voided.length === 0) {
      return { result: "skipped", reason: "nothing_to_restore", entryId: earning.id };
    }
    await tx
      .update(commissionEntries)
      .set({ state: "void", voidReason: `refund_${refund.status}` })
      .where(
        and(
          inArray(commissionEntries.id, voided),
          inArray(commissionEntries.state, ["pending", "approved"]),
        ),
      );

    // What the charge still has refunded, if more than the reversals left (pending only).
    const live = await tx
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.reversesEntryId, earning.id));
    const again = planReversal({
      earning: toLedgerEntry(earning),
      existingReversals: live.map(toLedgerEntry),
      chargeAmount: charge.amount,
      reversedAmount: charge.amountRefunded,
      now: deps.now(),
      voidWhenFull: false,
    });
    if (again.action === "reverse") {
      await tx.insert(commissionEntries).values({
        ...entryColumns(again.entry),
        programId: earning.programId,
        stripeEventId: null,
      });
    }
    return {
      result: "restored",
      entryId: earning.id,
      voidedReversals: voided,
      refunds: again.action,
    };
  });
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

async function handleSubscription(
  deps: ProcessDeps,
  subscription: SubscriptionPayload,
  type: string,
): Promise<Outcome> {
  const customerId = stripeIdOf(subscription.customer);
  if (!customerId) return { result: "skipped", reason: "no_customer" };
  const ended = type === "customer.subscription.deleted";
  const updated = await deps.db
    .update(referrals)
    .set({
      subscriptionStatus: subscription.status,
      ...(ended
        ? {
            subscriptionEndedAt: subscription.ended_at
              ? new Date(subscription.ended_at * 1000)
              : deps.now(),
          }
        : {}),
    })
    .where(eq(referrals.stripeCustomerId, customerId))
    .returning({ id: referrals.id });
  return updated.length > 0
    ? { result: ended ? "subscription_ended" : "subscription_updated", referralId: updated[0]?.id }
    : { result: "skipped", reason: "customer_not_referred" };
}

export { NotConfiguredError };
