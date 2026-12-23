import type { BillingProvider } from "../../lib/provider-ids";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database, Transaction as Tx } from "../db/index";
import { billingEvents, clicks, referrals } from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import { recordAudit } from "../services/audit";
import { deliverWebhooksSoon } from "../services/change-events";
import { installCheckClickId, recordAttributionCheck } from "../services/install";
import { loadPartnerTerms, storeProductEligible } from "../services/terms";
import {
  applyReversal,
  decideNewReferral,
  findEarningForUpdate,
  insertReferral,
  isCrossProviderCustomerKey,
  listReversals,
  liveReversals,
  lockPayment,
  type NewReferralDecision,
  type ReferralRow,
  recordEarning,
  samePaymentKeys,
  voidReversals,
} from "./ledger";

const ISO_CURRENCY = /^[a-z]{3}$/;

/** Any connector may report through this pipeline (the stores do); events land in `billing_events`. */
export type BillingProviderName = BillingProvider;

export type CanonicalOutcome = Record<string, unknown> & { result: string };

/** How much of a payment a refund returns; see `transaction.refunded`. */
export type Refunded = { amountMinor: number; ofMinor?: number; incremental?: boolean };

/** One line of a web payment: product, tax-inclusive amount and the tax inside it, minor units. */
export type CanonicalLineItem = {
  productId: string | null;
  amountMinor: number;
  taxMinor: number;
};

export type CanonicalAttributionSignal = {
  clickId?: string | null;
  promotionCodePartnerId?: string | null;
  /** Optional buyer email (e.g. RevenueCat `$email`) for self-referral blocking. */
  customerEmail?: string | null;
  /**
   * When the customer took `clickId` up, when the provider can tell: the app binding its own user
   * id to it (`mobile_attribution_tokens`), or RevenueCat's referral attribute being set. A click
   * taken up after the purchase cannot claim it, so a code entered (or a link opened) once
   * subscribed does not take over the renewals.
   */
  boundAt?: Date | null;
};

/**
 * Platform-agnostic canonical billing events (L4).
 *
 * Every billing connector (App Store, Google Play, RevenueCat, …) translates its native payload or
 * API snapshot into one of these events. All attribution, referral inheritance, commission ledger
 * mutations, Q4 refund/void guards, and notification dispatch happen in one place below.
 */
export type CanonicalBillingEvent =
  | {
      kind: "test";
      provider: BillingProviderName;
      eventId: string;
      eventType: string;
      environment: string;
      extraOutcome?: Record<string, unknown>;
    }
  | {
      kind: "ignored";
      provider: BillingProviderName;
      eventId: string;
      eventType: string;
      environment: string;
      transactionId?: string | null;
      originalTransactionId?: string | null;
      reason?: string;
      extraOutcome?: Record<string, unknown>;
    }
  | {
      kind: "transaction.succeeded";
      provider: BillingProviderName;
      eventId: string;
      eventType: string;
      environment: string;
      transactionId: string;
      originalTransactionId: string;
      /** Primary customer/subscription key stored on `referrals.customer_key`. */
      customerKey: string;
      /** Candidate keys checked when matching an existing referral (primary + linked/aliases). */
      candidateCustomerKeys: readonly string[];
      /** Deterministic idempotency key for `commission_entries.payment_key`. */
      paymentKey: string;
      productId: string;
      /** Paid amount in ISO 4217 minor units. 0 locks the referral (e.g. free trial) without earning. */
      amountMinor: number;
      /**
       * The tax included in `amountMinor`, in minor units. Commissions are on the price without
       * tax, like Stripe's; store fees are not deducted, so the owner's rate means what it says.
       */
      taxMinor?: number;
      currency: string;
      occurredAt: Date;
      /**
       * Per-line amounts and products (web providers). When present, the earning is recorded
       * per line with web product eligibility (`terms.program.eligibleProductIds`; empty = all,
       * a null product counts), like Stripe's `recordEarning`. Without it the whole amount is
       * one line for `productId` (current store behaviour).
       */
      lineItems?: readonly CanonicalLineItem[];
      /**
       * When the customer bought what this payment pays for: the payment itself for a purchase,
       * the subscription's first purchase for a renewal. A click made later cannot claim the
       * customer. Defaults to `occurredAt`.
       */
      purchasedAt?: Date;
      isOneTime?: boolean;
      subscriptionExpiresAt?: Date | null;
      nextSyncAt?: Date | null;
      attribution?: CanonicalAttributionSignal;
      extraOutcome?: Record<string, unknown>;
    }
  | {
      kind: "transaction.refunded";
      provider: BillingProviderName;
      eventId: string;
      eventType: string;
      environment: string;
      transactionId?: string | null;
      originalTransactionId?: string | null;
      paymentKey: string;
      reason: string;
      /**
       * A partial refund, without tax (the commission's base): what the payment has had
       * refunded so far of what it charged (Google Play), or with `incremental`, this refund's
       * own amount (RevenueCat), of the commission's revenue unless `ofMinor` says. Absent, the
       * whole payment is refunded.
       */
      refunded?: Refunded;
      /**
       * The provider can take the refund back (Apple's REFUND_REVERSED): a reversal is appended
       * rather than the commission voided, since void entries never come back.
       */
      reversible?: boolean;
      extraOutcome?: Record<string, unknown>;
    }
  | {
      kind: "transaction.refund_reversed";
      provider: BillingProviderName;
      eventId: string;
      eventType: string;
      environment: string;
      transactionId?: string | null;
      originalTransactionId?: string | null;
      paymentKey: string;
      /**
       * Restricts which refund reversals are voided to refund events with this
       * `billing_events.transaction_id` (a refund or dispute id) and/or `refund_reason`.
       * Without it every live refund reversal of the payment is restored.
       */
      match?: { transactionId?: string; reason?: string };
      extraOutcome?: Record<string, unknown>;
    }
  | {
      kind: "subscription.product_changed";
      provider: BillingProviderName;
      eventId: string;
      eventType: string;
      environment: string;
      transactionId?: string | null;
      originalTransactionId?: string | null;
      fromCustomerKeys: readonly string[];
      toCustomerKey: string;
      subscriptionExpiresAt?: Date | null;
      nextSyncAt?: Date | null;
      extraOutcome?: Record<string, unknown>;
    }
  | {
      kind: "subscription.expired";
      provider: BillingProviderName;
      eventId: string;
      eventType: string;
      environment: string;
      transactionId?: string | null;
      originalTransactionId?: string | null;
      candidateCustomerKeys: readonly string[];
      endedAt: Date;
      extraOutcome?: Record<string, unknown>;
    };

/**
 * Refunds and disputes a restoring event (a dispute won, a refund that failed) already named:
 * providers do not order deliveries, so the restore can be recorded before what it restores.
 * Such a refund or dispute is then never applied. Restores record the id they name as
 * `restoresTransactionId` in their outcome.
 */
async function restoredTransactionIds(
  tx: Tx,
  provider: BillingProviderName,
  transactionIds: readonly (string | null)[],
): Promise<Set<string>> {
  const ids = [...new Set(transactionIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Set();
  const restoresId = sql<string>`${billingEvents.outcome}->>'restoresTransactionId'`;
  const rows = await tx
    .select({ id: restoresId })
    .from(billingEvents)
    .where(and(eq(billingEvents.provider, provider), inArray(restoresId, ids)));
  return new Set(rows.map((row) => row.id));
}

/** Reverses (or voids, while pending) the earning for a refunded payment, if it is recorded. */
async function reverseEarning(
  tx: Tx,
  input: {
    paymentKey: string;
    reason: string;
    eventId: string;
    now: Date;
    refunded?: Refunded;
    reversible?: boolean;
  },
): Promise<CanonicalOutcome | null> {
  const earning = await findEarningForUpdate(tx, input.paymentKey);
  if (!earning) return null;
  const reversals = await listReversals(tx, earning.id);

  // A partial refund reverses its share of the commission. Cumulative amounts append only what
  // is missing; an incremental one adds its own share to what is already reversed (its event is
  // applied once). Refunds that add up to the payment void it (or reverse it all, if reversible).
  const revenue = input.refunded?.ofMinor ?? earning.commissionableRevenue ?? earning.amount;
  const alreadyReversed = reversals
    .filter((entry) => entry.state !== "void")
    .reduce((sum, entry) => sum - entry.amount, 0);
  const share = input.refunded?.incremental
    ? {
        chargeAmount: earning.amount,
        reversedAmount:
          alreadyReversed +
          (revenue > 0 ? Math.round((earning.amount * input.refunded.amountMinor) / revenue) : 0),
      }
    : { chargeAmount: revenue, reversedAmount: input.refunded?.amountMinor ?? revenue };
  return applyReversal(tx, {
    earning,
    reversals,
    ...share,
    voidWhenFull: !input.reversible,
    eventId: input.eventId,
    voidReason: input.reason,
    now: input.now,
  });
}

/** Device and store clocks drift: a binding this soon after a purchase still counts as before it. */
export const CLICK_CLOCK_SKEW_MS = 5_000;

type ReferralInput = {
  provider: BillingProviderName;
  customerKey: string;
  candidateCustomerKeys: readonly string[];
  isOneTime?: boolean;
  subscriptionExpiresAt?: Date | null;
  nextSyncAt?: Date | null;
  attribution?: CanonicalAttributionSignal;
  occurredAt: Date;
  purchasedAt?: Date;
  installCheckId: string | null;
};

/** Store keys rotate (plan changes, linked tokens), so a store referral starts its own lineage. */
function insertStoreReferral(tx: Tx, input: ReferralInput, decision: NewReferralDecision) {
  return insertReferral(tx, {
    customerKey: input.customerKey,
    decision,
    ownRoot: true,
    values: {
      promotionCodeId: null,
      subscriptionStatus: input.isOneTime ? null : "active",
      subscriptionExpiresAt: input.subscriptionExpiresAt ?? null,
      nextSyncAt: input.nextSyncAt ?? null,
    },
  });
}

async function resolveOrCreateReferral(
  tx: Tx,
  input: ReferralInput,
): Promise<{ referral: ReferralRow | null; decision: string }> {
  const clickId = input.attribution?.clickId ?? null;
  const promoPartnerId = input.attribution?.promotionCodePartnerId ?? null;
  const customerEmail = input.attribution?.customerEmail;
  const [click] = clickId
    ? await tx
        .select({ clickId: clicks.id, partnerId: clicks.partnerId, createdAt: clicks.createdAt })
        .from(clicks)
        .where(eq(clicks.id, clickId))
    : [];
  // A user id bound to a click after the purchase cannot claim it: a code entered once
  // subscribed must not take over the subscription's renewals.
  const boundAt = input.attribution?.boundAt ?? null;
  const purchasedAt = input.purchasedAt ?? input.occurredAt;
  const usableClick =
    click && (!boundAt || boundAt.getTime() <= purchasedAt.getTime() + CLICK_CLOCK_SKEW_MS)
      ? click
      : null;
  /** When the customer took this click up: the binding if any, else the click itself. */
  const claimedAt = usableClick ? (boundAt ?? usableClick.createdAt) : null;

  const uniqueKeys = [...new Set([input.customerKey, ...input.candidateCustomerKeys])].filter(
    (k) => k.length > 0,
  );
  if (uniqueKeys.length > 0) {
    const [existing] = await tx
      .select()
      .from(referrals)
      .where(inArray(referrals.customerKey, uniqueKeys))
      .for("update");
    if (existing) {
      // A payment after the recorded end means the customer subscribed again. One from before
      // it is a late delivery: stores do not order webhooks, and RevenueCat sends a Test Store
      // subscription's last RENEWAL after its EXPIRATION. It still earns, but must not reopen.
      const subscribedAgain =
        !input.isOneTime &&
        existing.subscriptionStatus === "expired" &&
        (!existing.subscriptionEndedAt ||
          input.occurredAt.getTime() > existing.subscriptionEndedAt.getTime());

      // A lapsed customer who comes back with another partner's code, entered after the
      // subscription ended, belongs to that partner from now on. The earlier referral keeps
      // its history; an active subscription is never taken over.
      if (
        subscribedAgain &&
        usableClick &&
        claimedAt &&
        usableClick.partnerId !== existing.partnerId &&
        existing.subscriptionEndedAt &&
        claimedAt.getTime() > existing.subscriptionEndedAt.getTime()
      ) {
        const next = await decideNewReferral(tx, {
          provider: input.provider,
          click: usableClick,
          promotionCodePartnerId: null,
          customerEmail,
          occurredAt: input.occurredAt,
        });
        if (next.kind === "new") {
          // Free the customer key for the new referral; the old row stays for its commissions.
          await tx
            .update(referrals)
            .set({
              customerKey: `${existing.customerKey}#${existing.id}`,
              nextSyncAt: null,
              updatedAt: new Date(),
            })
            .where(eq(referrals.id, existing.id));
          const created = await insertStoreReferral(tx, input, next.decision);
          await recordAudit(tx, {
            type: "referral.reattributed",
            subjectType: "referral",
            subjectId: created?.id ?? existing.id,
            data: {
              provider: input.provider,
              previousReferralId: existing.id,
              previousPartnerId: existing.partnerId,
              partnerId: next.decision.partnerId,
              clickId: next.decision.clickId,
            },
          });
          return { referral: created, decision: "reattributed_click" };
        }
      }

      // Follow plan upgrades/token rotations (e.g. Google Play linkedPurchaseToken A -> B -> C)
      // by advancing customerKey to the newest key while preserving rootReferralId.
      // Cross-provider twin keys keep the original customerKey stable.
      const updates: Partial<typeof referrals.$inferInsert> = {};
      if (
        existing.customerKey !== input.customerKey &&
        !isCrossProviderCustomerKey(existing.customerKey, input.customerKey)
      ) {
        updates.customerKey = input.customerKey;
        if (!existing.rootReferralId) updates.rootReferralId = existing.id;
      }
      if (input.subscriptionExpiresAt !== undefined) {
        updates.subscriptionExpiresAt = input.subscriptionExpiresAt;
      }
      if (input.nextSyncAt !== undefined) {
        updates.nextSyncAt = input.nextSyncAt;
      }
      if (subscribedAgain) {
        updates.subscriptionStatus = "active";
        updates.subscriptionEndedAt = null;
      }
      if (Object.keys(updates).length > 0) {
        await tx
          .update(referrals)
          .set({ ...updates, updatedAt: new Date() })
          .where(eq(referrals.id, existing.id));
      }
      return { referral: { ...existing, ...updates }, decision: "existing" };
    }
  }

  if (clickId && input.installCheckId && clickId === input.installCheckId) {
    await recordAttributionCheck(tx, input.occurredAt);
    return { referral: null, decision: "install_check" };
  }

  if (!usableClick && !promoPartnerId) {
    return { referral: null, decision: click ? "click_after_purchase" : "no_signal" };
  }

  const next = await decideNewReferral(tx, {
    provider: input.provider,
    click: usableClick,
    promotionCodePartnerId: promoPartnerId,
    customerEmail,
    occurredAt: input.occurredAt,
  });
  if (next.kind !== "new") return { referral: null, decision: next.reason };
  const created = await insertStoreReferral(tx, input, next.decision);
  return { referral: created, decision: `new_${next.decision.source}` };
}

/**
 * Projects a single canonical billing event into L5 (`referrals`) and L6 (`commission_entries`).
 * Completely platform-agnostic: all billing providers share the exact same attribution, hold,
 * Q4 reversal freeze, and notification rules.
 */
export async function applyCanonicalBillingEvent(input: {
  db: Database;
  jobs: JobSender;
  authSecret: string;
  event: CanonicalBillingEvent;
  now: Date;
}): Promise<CanonicalOutcome> {
  const { event } = input;

  if (event.kind === "test") {
    return { result: "test_received", ...event.extraOutcome };
  }
  if (event.kind === "ignored") {
    return {
      result: "ignored",
      ...(event.reason ? { reason: event.reason } : {}),
      ...event.extraOutcome,
    };
  }

  if (event.kind === "subscription.product_changed") {
    const uniqueFrom = [...new Set(event.fromCustomerKeys)].filter((k) => k.length > 0);
    if (uniqueFrom.length === 0) {
      return { result: "skipped", reason: "customer_not_referred", ...event.extraOutcome };
    }
    const [existing] = await input.db
      .select()
      .from(referrals)
      .where(inArray(referrals.customerKey, uniqueFrom));
    if (!existing) {
      return { result: "skipped", reason: "customer_not_referred", ...event.extraOutcome };
    }
    await input.db
      .update(referrals)
      .set({
        customerKey: event.toCustomerKey,
        rootReferralId: existing.rootReferralId ?? existing.id,
        ...(event.subscriptionExpiresAt !== undefined
          ? { subscriptionExpiresAt: event.subscriptionExpiresAt }
          : {}),
        ...(event.nextSyncAt !== undefined ? { nextSyncAt: event.nextSyncAt } : {}),
        updatedAt: input.now,
      })
      .where(eq(referrals.id, existing.id));
    return { result: "product_changed", referralId: existing.id, ...event.extraOutcome };
  }

  if (event.kind === "subscription.expired") {
    const keys = [...new Set(event.candidateCustomerKeys)].filter((k) => k.length > 0);
    if (keys.length === 0) {
      return { result: "skipped", reason: "customer_not_referred", ...event.extraOutcome };
    }
    const updated = await input.db
      .update(referrals)
      .set({
        subscriptionStatus: "expired",
        subscriptionEndedAt: event.endedAt,
        nextSyncAt: null,
        updatedAt: input.now,
      })
      .where(inArray(referrals.customerKey, keys))
      .returning({ id: referrals.id });
    return updated.length > 0
      ? { result: "subscription_ended", referralId: updated[0]?.id, ...event.extraOutcome }
      : { result: "skipped", reason: "customer_not_referred", ...event.extraOutcome };
  }

  if (event.kind === "transaction.refund_reversed") {
    const outcome = await input.db.transaction(async (tx): Promise<CanonicalOutcome> => {
      await lockPayment(tx, event.paymentKey);
      const earning = await findEarningForUpdate(tx, event.paymentKey);
      if (!earning) return { result: "skipped", reason: "no_earning_for_payment" };
      // The reversals the payment's refunds appended, unless paid out already. `match` narrows
      // to refund events with that transaction id / refund reason (e.g. a won dispute restores
      // only its own reversal, and a failed refund only itself).
      const live = liveReversals(await listReversals(tx, earning.id));
      const sourceIds = [
        ...new Set(live.flatMap((entry) => (entry.sourceEventId ? [entry.sourceEventId] : []))),
      ];
      let matchingSourceIds = new Set(sourceIds);
      if (event.match && sourceIds.length > 0) {
        const matched = await tx
          .select({ id: billingEvents.id })
          .from(billingEvents)
          .where(
            and(
              inArray(billingEvents.id, sourceIds),
              event.match.transactionId !== undefined
                ? eq(billingEvents.transactionId, event.match.transactionId)
                : undefined,
              event.match.reason !== undefined
                ? eq(billingEvents.refundReason, event.match.reason)
                : undefined,
            ),
          );
        matchingSourceIds = new Set(matched.map((row) => row.id));
      } else if (event.match) {
        matchingSourceIds = new Set();
      }
      const reversals = live.filter(
        (entry) => entry.sourceEventId !== null && matchingSourceIds.has(entry.sourceEventId),
      );
      if (reversals.length === 0) {
        return {
          result: "skipped",
          reason: "nothing_to_restore",
          entryId: earning.id,
          referralId: earning.referralId,
        };
      }
      const ids = reversals.map((entry) => entry.id);
      await voidReversals(tx, ids, "refund_reversed");
      return {
        result: "restored",
        entryId: earning.id,
        voidedReversals: ids,
        referralId: earning.referralId,
      };
    });
    return {
      ...outcome,
      // Read by `restoredTransactionIds`: a refund or dispute with this id arriving later
      // (out of order) is not applied.
      ...(event.match?.transactionId ? { restoresTransactionId: event.match.transactionId } : {}),
      ...event.extraOutcome,
    };
  }

  if (event.kind === "transaction.refunded") {
    const outcome = await input.db.transaction(async (tx): Promise<CanonicalOutcome> => {
      await lockPayment(tx, event.paymentKey);
      const transactionId = event.transactionId ?? null;
      if ((await restoredTransactionIds(tx, event.provider, [transactionId])).size > 0) {
        return { result: "skipped", reason: "already_restored" };
      }
      // A refund delivered before its payment stays recorded with the event
      // (`refunded_payment_key`) and is applied when the payment's earning is.
      return (
        (await reverseEarning(tx, {
          paymentKey: event.paymentKey,
          reason: event.reason,
          eventId: event.eventId,
          now: input.now,
          refunded: event.refunded,
          reversible: event.reversible,
        })) ?? { result: "skipped", reason: "no_earning_for_payment" }
      );
    });
    if (outcome.result === "reversed" && typeof outcome.entryId === "string") {
      await input.jobs.send(
        QUEUES.notification,
        {
          type: "commission_reversed",
          entryId: outcome.entryId,
          reason: event.reason === "dispute" ? "dispute" : "refund",
        },
        { singletonKey: `reversed:${outcome.entryId}` },
      );
    }
    // The reversal event was queued in the transaction above; send it now, not at the next tick.
    if (outcome.result === "reversed" || outcome.result === "voided") {
      await deliverWebhooksSoon(input.db, input.jobs);
    }
    return { ...outcome, ...event.extraOutcome };
  }

  // kind === "transaction.succeeded"
  const outcome = await input.db.transaction(async (tx): Promise<CanonicalOutcome> => {
    const { referral, decision } = await resolveOrCreateReferral(tx, {
      provider: event.provider,
      customerKey: event.customerKey,
      candidateCustomerKeys: event.candidateCustomerKeys,
      isOneTime: event.isOneTime,
      subscriptionExpiresAt: event.subscriptionExpiresAt,
      nextSyncAt: event.nextSyncAt,
      attribution: event.attribution,
      occurredAt: event.occurredAt,
      purchasedAt: event.purchasedAt,
      installCheckId: installCheckClickId(input.authSecret),
    });
    if (!referral) return { result: "unattributed", reason: decision };

    const currency = event.currency.trim().toLowerCase();
    if (event.amountMinor <= 0 || !ISO_CURRENCY.test(currency)) {
      return {
        result: "skipped",
        reason: "nothing_paid",
        referralId: referral.id,
        decision,
      };
    }

    const terms = await loadPartnerTerms(tx, referral.partnerId);
    if (!terms) return { result: "skipped", reason: "partner_missing", referralId: referral.id };
    if (!(await storeProductEligible(tx, terms.programId, event.provider, event.productId))) {
      return {
        result: "skipped",
        reason: "product_not_eligible",
        referralId: referral.id,
        decision,
      };
    }

    // Web providers report per-line products and amounts: `eligibleProductIds` filters the web
    // catalog exactly like Stripe (a null product counts). Store products were checked against
    // the program's store selection above; their product id is still recorded on
    // `commission_entry_items`.
    const eligible = new Set(terms.program.eligibleProductIds);
    const paymentLines =
      event.lineItems === undefined
        ? [
            {
              amount: event.amountMinor,
              taxAmount: Math.min(Math.max(0, event.taxMinor ?? 0), event.amountMinor),
              productId: null,
            },
          ]
        : event.lineItems.map((line) => ({
            amount: line.amountMinor,
            taxAmount: Math.min(Math.max(0, line.taxMinor), Math.max(0, line.amountMinor)),
            productId: line.productId,
          }));
    const items =
      event.lineItems === undefined
        ? [{ productId: event.productId, amount: event.amountMinor, eligible: true }]
        : event.lineItems.map((line) => ({
            productId: line.productId,
            amount: Math.max(0, line.amountMinor - line.taxMinor),
            eligible:
              eligible.size === 0 || line.productId === null || eligible.has(line.productId),
          }));
    const earned = await recordEarning(tx, {
      referral,
      terms,
      payment: {
        paymentKey: event.paymentKey,
        currency,
        occurredAt: event.occurredAt,
        lineItems: paymentLines,
      },
      items,
      eventId: event.eventId,
      now: input.now,
    });
    const entry = earned.entry;
    if (!entry) return { ...earned.outcome, referralId: referral.id, decision };

    // Refunds (including multiple partial refunds) may have been delivered before their payment.
    const priorRefunds = await tx
      .select({
        id: billingEvents.id,
        transactionId: billingEvents.transactionId,
        reason: billingEvents.refundReason,
        amountMinor: billingEvents.refundAmountMinor,
        reversible: billingEvents.refundReversible,
      })
      .from(billingEvents)
      .where(and(inArray(billingEvents.refundedPaymentKey, samePaymentKeys(event.paymentKey))))
      .orderBy(asc(billingEvents.receivedAt));
    const restored = await restoredTransactionIds(
      tx,
      event.provider,
      priorRefunds.map((refund) => refund.transactionId),
    );
    let refunded: CanonicalOutcome | null = null;
    for (const refund of priorRefunds) {
      if (refund.transactionId && restored.has(refund.transactionId)) continue;
      const reversal = await reverseEarning(tx, {
        paymentKey: event.paymentKey,
        reason: refund.reason ?? "refund",
        eventId: refund.id,
        now: input.now,
        reversible: refund.reversible,
        refunded:
          refund.amountMinor === null
            ? undefined
            : { amountMinor: refund.amountMinor, incremental: true },
      });
      if (reversal && reversal.result !== "skipped") {
        refunded = { eventId: refund.id, ...reversal };
      }
    }

    return {
      result: "earned",
      entryId: entry.id,
      amount: entry.amount,
      currency: entry.currency,
      referralId: referral.id,
      decision,
      ...(refunded ? { refunded } : {}),
    };
  });

  if (outcome.result === "earned" && !outcome.refunded && typeof outcome.entryId === "string") {
    await input.jobs.send(
      QUEUES.notification,
      { type: "commission_earned", entryId: outcome.entryId },
      { singletonKey: `earned:${outcome.entryId}` },
    );
  }
  // The created (and any prior-refund reversed) events were queued in the transaction above, and
  // so was the notice that the owner's test purchase proved the integration.
  if (outcome.result === "earned" || outcome.reason === "install_check") {
    await deliverWebhooksSoon(input.db, input.jobs);
  }

  return { ...outcome, ...event.extraOutcome };
}

/**
 * Deduplicates an inbound/pulled canonical event in `billing_events`, applies it through
 * `applyCanonicalBillingEvent`, and records the final status & outcome.
 */
export async function recordAndApplyCanonicalEvent(input: {
  db: Database;
  jobs: JobSender;
  authSecret: string;
  event: CanonicalBillingEvent;
  now: Date;
}): Promise<{ duplicate: boolean; outcome: CanonicalOutcome }> {
  const { event } = input;
  const transactionId =
    "transactionId" in event && event.transactionId ? event.transactionId : null;
  const originalTransactionId =
    "originalTransactionId" in event && event.originalTransactionId
      ? event.originalTransactionId
      : null;

  const inserted = await input.db
    .insert(billingEvents)
    .values({
      id: event.eventId,
      provider: event.provider,
      eventType: event.eventType,
      environment: event.environment,
      transactionId,
      originalTransactionId,
      // When the provider says it happened: read back to place a payment within its subscription.
      providerCreatedAt:
        event.kind === "transaction.succeeded"
          ? event.occurredAt
          : event.kind === "subscription.expired"
            ? event.endedAt
            : null,
      status: "received",
      // Kept for a payment recorded later: a whole refund, or an incremental one with its amount
      // (a cumulative share is read again from the order).
      ...(event.kind === "transaction.refunded" && (!event.refunded || event.refunded.incremental)
        ? {
            refundedPaymentKey: event.paymentKey,
            refundReason: event.reason,
            refundAmountMinor: event.refunded?.amountMinor ?? null,
            refundReversible: event.reversible === true,
          }
        : {}),
    })
    // A delivery that failed is processed again when the provider redelivers it; anything
    // else already recorded is a duplicate.
    .onConflictDoUpdate({
      target: [billingEvents.id, billingEvents.tenantId],
      set: { status: "received", error: null },
      setWhere: eq(billingEvents.status, "failed"),
    })
    .returning({ id: billingEvents.id });

  if (inserted.length === 0) {
    return { duplicate: true, outcome: { result: "duplicate" } };
  }

  try {
    const outcome = await applyCanonicalBillingEvent(input);
    await input.db
      .update(billingEvents)
      .set({
        status: outcome.result === "ignored" ? "ignored" : "processed",
        outcome,
        error: null,
        processedAt: input.now,
      })
      .where(eq(billingEvents.id, event.eventId));
    return { duplicate: false, outcome };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await input.db
      .update(billingEvents)
      .set({ status: "failed", error: message })
      .where(eq(billingEvents.id, event.eventId));
    throw error;
  }
}
