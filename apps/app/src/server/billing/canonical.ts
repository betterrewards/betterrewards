import {
  createId,
  decideAttribution,
  isSelfReferral,
  type LedgerEntry,
  planEarning,
  planReversal,
} from "@betterrewards/core";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Database, Transaction as Tx } from "../db/index";
import {
  billingProviderEvents,
  clicks,
  commissionEntries,
  commissionEntryItems,
  partners as partnerTable,
  referrals,
  users,
} from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import { recordAudit } from "../services/audit";
import { installCheckClickId, recordAttributionCheck } from "../services/install";
import { loadAttributionPartners, loadPartnerTerms, storeProductEligible } from "../services/terms";

const ISO_CURRENCY = /^[a-z]{3}$/;

export type BillingProviderName = "apple_iap" | "google_play" | "revenuecat";

export type CanonicalOutcome = Record<string, unknown> & { result: string };

/** How much of a payment a refund returns; see `transaction.refunded`. */
export type Refunded = { amountMinor: number; ofMinor?: number; incremental?: boolean };

export type CanonicalAttributionSignal = {
  clickId?: string | null;
  promotionCodePartnerId?: string | null;
  /** Optional buyer email (e.g. RevenueCat `$email`) for self-referral blocking. */
  customerEmail?: string | null;
  /**
   * When the app bound its own user id to `clickId`, if the click came from that binding
   * (`mobile_attribution_tokens`). A binding made after the purchase cannot claim it, so a code
   * entered once subscribed does not take over the renewals.
   */
  boundAt?: Date | null;
};

/**
 * Platform-agnostic canonical billing events (L4).
 *
 * Every billing connector (Apple IAP, Google Play, RevenueCat, …) translates its native payload or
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
      /** Primary customer/subscription key stored on `referrals.stripe_customer_id`. */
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

/**
 * Serializes a payment's earning and its refunds: stores do not order their deliveries, and
 * without the lock a refund could look for the earning while a concurrent delivery is still
 * recording it, and both would miss each other.
 */
async function lockPayment(tx: Tx, paymentKey: string): Promise<void> {
  const key = storePaymentId(paymentKey) ?? paymentKey;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/** The store's own order or transaction id inside a payment key, for keys that carry one. */
function storePaymentId(paymentKey: string): string | null {
  if (paymentKey.startsWith("pi_")) return `store:${paymentKey}`;
  const separator = paymentKey.indexOf(":");
  const prefix = paymentKey.slice(0, separator);
  const id = paymentKey.slice(separator + 1);
  return separator > 0 && id && ["rc", "gplay", "apple"].includes(prefix) ? `store:${id}` : null;
}

/**
 * The keys one store payment can have: RevenueCat reports a Google Play, App Store, or Stripe
 * purchase under the store's own order, transaction, or PaymentIntent id, so with both
 * integrations connected the same payment earns once and a refund through either reverses it.
 */
export function samePaymentKeys(paymentKey: string): string[] {
  if (paymentKey.startsWith("pi_")) return [paymentKey, `rc:${paymentKey}`];
  const id = storePaymentId(paymentKey)?.slice("store:".length);
  if (!id) return [paymentKey];
  if (paymentKey.startsWith("rc:")) {
    return id.startsWith("pi_")
      ? [paymentKey, id, `gplay:${id}`, `apple:${id}`]
      : [paymentKey, `gplay:${id}`, `apple:${id}`];
  }
  return [paymentKey, `rc:${id}`];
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
  const [earning] = await tx
    .select()
    .from(commissionEntries)
    .where(
      and(
        eq(commissionEntries.kind, "earning"),
        inArray(commissionEntries.paymentKey, samePaymentKeys(input.paymentKey)),
      ),
    )
    .for("update");
  if (!earning) return null;

  const reversals = await tx
    .select()
    .from(commissionEntries)
    .where(eq(commissionEntries.reversesEntryId, earning.id));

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
  const plan = planReversal({
    earning: toLedgerEntry(earning),
    existingReversals: reversals.map(toLedgerEntry),
    ...share,
    now: input.now,
    voidWhenFull: !input.reversible,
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
}

/** Device and store clocks drift: a binding this soon after a purchase still counts as before it. */
const CLICK_CLOCK_SKEW_MS = 5_000;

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

type NewReferralDecision = {
  partnerId: string;
  source: "click" | "promotion_code";
  clickId: string | null;
};

/** Whether the buyer is the partner themselves (by email), recording the block when so. */
async function isBlockedSelfReferral(
  tx: Tx,
  input: ReferralInput,
  decision: NewReferralDecision,
): Promise<boolean> {
  const customerEmail = input.attribution?.customerEmail?.trim() || null;
  if (!customerEmail) return false;
  const [person] = await tx
    .select({ email: partnerTable.email, accountEmail: users.email })
    .from(partnerTable)
    .leftJoin(users, eq(users.id, partnerTable.userId))
    .where(eq(partnerTable.id, decision.partnerId));
  if (
    !person ||
    !isSelfReferral(customerEmail, [
      person.email,
      ...(person.accountEmail ? [person.accountEmail] : []),
    ])
  ) {
    return false;
  }
  await recordAudit(tx, {
    type: "referral.self_blocked",
    subjectType: "partner",
    subjectId: decision.partnerId,
    data: { source: decision.source, provider: input.provider },
  });
  return true;
}

async function insertReferral(
  tx: Tx,
  input: ReferralInput,
  decision: NewReferralDecision,
): Promise<typeof referrals.$inferSelect | null> {
  const refId = createId("ref");
  await tx
    .insert(referrals)
    .values({
      id: refId,
      rootReferralId: refId,
      partnerId: decision.partnerId,
      stripeCustomerId: input.customerKey,
      source: decision.source,
      clickId: decision.clickId,
      promotionCodeId: null,
      subscriptionStatus: input.isOneTime ? null : "active",
      subscriptionExpiresAt: input.subscriptionExpiresAt ?? null,
      nextSyncAt: input.nextSyncAt ?? null,
    })
    .onConflictDoNothing({ target: referrals.stripeCustomerId });

  const [created] = await tx
    .select()
    .from(referrals)
    .where(eq(referrals.stripeCustomerId, input.customerKey))
    .for("update");
  return created ?? null;
}

async function resolveOrCreateReferral(
  tx: Tx,
  input: ReferralInput,
): Promise<{ referral: typeof referrals.$inferSelect | null; decision: string }> {
  const clickId = input.attribution?.clickId ?? null;
  const promoPartnerId = input.attribution?.promotionCodePartnerId ?? null;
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
      .where(inArray(referrals.stripeCustomerId, uniqueKeys))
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
        const partners = await loadAttributionPartners(tx, [usableClick.partnerId]);
        const decision = decideAttribution({
          existingReferral: null,
          promotionCodePartnerId: null,
          click: usableClick,
          partners,
          occurredAt: input.occurredAt,
        });
        if (decision.kind === "new" && !(await isBlockedSelfReferral(tx, input, decision))) {
          // Free the customer key for the new referral; the old row stays for its commissions.
          await tx
            .update(referrals)
            .set({
              stripeCustomerId: `${existing.stripeCustomerId}#${existing.id}`,
              nextSyncAt: null,
              updatedAt: new Date(),
            })
            .where(eq(referrals.id, existing.id));
          const created = await insertReferral(tx, input, decision);
          await recordAudit(tx, {
            type: "referral.reattributed",
            subjectType: "referral",
            subjectId: created?.id ?? existing.id,
            data: {
              provider: input.provider,
              previousReferralId: existing.id,
              previousPartnerId: existing.partnerId,
              partnerId: decision.partnerId,
              clickId: decision.clickId,
            },
          });
          return { referral: created, decision: "reattributed_click" };
        }
      }

      // Follow plan upgrades/token rotations (e.g. Google Play linkedPurchaseToken A -> B -> C)
      // by advancing stripeCustomerId to the newest key while preserving rootReferralId.
      // Cross-provider twin keys (rc:<id> <-> apple:<id>) keep the original customerKey stable.
      const updates: Partial<typeof referrals.$inferInsert> = {};
      const isCrossProviderTwin =
        (existing.stripeCustomerId.startsWith("rc:") && input.customerKey.startsWith("apple:")) ||
        (existing.stripeCustomerId.startsWith("apple:") && input.customerKey.startsWith("rc:"));
      if (existing.stripeCustomerId !== input.customerKey && !isCrossProviderTwin) {
        updates.stripeCustomerId = input.customerKey;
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

  const partnerIds = [promoPartnerId, usableClick?.partnerId].filter((id): id is string =>
    Boolean(id),
  );
  const partners = await loadAttributionPartners(tx, partnerIds);
  const decision = decideAttribution({
    existingReferral: null,
    promotionCodePartnerId: promoPartnerId,
    click: usableClick,
    partners,
    occurredAt: input.occurredAt,
  });
  if (decision.kind !== "new") {
    return { referral: null, decision: decision.kind === "none" ? decision.reason : decision.kind };
  }
  if (await isBlockedSelfReferral(tx, input, decision)) {
    return { referral: null, decision: "self_referral" };
  }
  const created = await insertReferral(tx, input, decision);
  return { referral: created, decision: `new_${decision.source}` };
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
      .where(inArray(referrals.stripeCustomerId, uniqueFrom));
    if (!existing) {
      return { result: "skipped", reason: "customer_not_referred", ...event.extraOutcome };
    }
    await input.db
      .update(referrals)
      .set({
        stripeCustomerId: event.toCustomerKey,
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
      .where(inArray(referrals.stripeCustomerId, keys))
      .returning({ id: referrals.id });
    return updated.length > 0
      ? { result: "subscription_ended", referralId: updated[0]?.id, ...event.extraOutcome }
      : { result: "skipped", reason: "customer_not_referred", ...event.extraOutcome };
  }

  if (event.kind === "transaction.refund_reversed") {
    const outcome = await input.db.transaction(async (tx): Promise<CanonicalOutcome> => {
      await lockPayment(tx, event.paymentKey);
      const keys = samePaymentKeys(event.paymentKey);
      const [earning] = await tx
        .select()
        .from(commissionEntries)
        .where(
          and(eq(commissionEntries.kind, "earning"), inArray(commissionEntries.paymentKey, keys)),
        )
        .for("update");
      if (!earning) return { result: "skipped", reason: "no_earning_for_payment" };
      // The reversals the payment's refunds appended, unless paid out already.
      const refunds = await tx
        .select({ id: billingProviderEvents.id })
        .from(billingProviderEvents)
        .where(inArray(billingProviderEvents.refundedPaymentKey, keys));
      const refundIds = new Set(refunds.map((row) => row.id));
      const reversals = (
        await tx
          .select()
          .from(commissionEntries)
          .where(eq(commissionEntries.reversesEntryId, earning.id))
      ).filter(
        (entry) =>
          (entry.state === "pending" || entry.state === "approved") &&
          entry.stripeEventId !== null &&
          refundIds.has(entry.stripeEventId),
      );
      if (reversals.length === 0) {
        return { result: "skipped", reason: "nothing_to_restore", entryId: earning.id };
      }
      const ids = reversals.map((entry) => entry.id);
      await tx
        .update(commissionEntries)
        .set({ state: "void", voidReason: "refund_reversed" })
        .where(
          and(
            inArray(commissionEntries.id, ids),
            inArray(commissionEntries.state, ["pending", "approved"]),
          ),
        );
      return { result: "restored", entryId: earning.id, voidedReversals: ids };
    });
    return { ...outcome, ...event.extraOutcome };
  }

  if (event.kind === "transaction.refunded") {
    const outcome = await input.db.transaction(async (tx) => {
      await lockPayment(tx, event.paymentKey);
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
      // App stores have refunds, not disputes.
      await input.jobs.send(
        QUEUES.notification,
        { type: "commission_reversed", entryId: outcome.entryId, reason: "refund" },
        { singletonKey: `reversed:${outcome.entryId}` },
      );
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

    const [first] = await tx
      .select({ createdAt: commissionEntries.createdAt })
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.referralId, referral.id),
          eq(commissionEntries.kind, "earning"),
          ne(commissionEntries.state, "void"),
        ),
      )
      .orderBy(asc(commissionEntries.createdAt))
      .limit(1);

    // `eligibleStripeProductIds` is scoped to Stripe Catalog products (`prod_*`); store products
    // were checked against the program's store selection above. The store product id is still
    // recorded on `commission_entry_items`.
    const plan = planEarning({
      payment: {
        paymentKey: event.paymentKey,
        currency,
        occurredAt: event.occurredAt,
        lineItems: [
          {
            amount: event.amountMinor,
            taxAmount: Math.min(Math.max(0, event.taxMinor ?? 0), event.amountMinor),
            stripeProductId: null,
          },
        ],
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

    await lockPayment(tx, event.paymentKey);
    const [other] = await tx
      .select({ id: commissionEntries.id, paymentKey: commissionEntries.paymentKey })
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.kind, "earning"),
          inArray(
            commissionEntries.paymentKey,
            samePaymentKeys(event.paymentKey).filter((key) => key !== event.paymentKey),
          ),
        ),
      );
    if (other) {
      return {
        result: "skipped",
        reason: "earned_through_another_integration",
        entryId: other.id,
        paymentKey: other.paymentKey,
        referralId: referral.id,
        decision,
      };
    }
    const inserted = await tx
      .insert(commissionEntries)
      .values({
        ...entryColumns(plan.entry),
        programId: terms.programId,
        commissionableRevenue: plan.commissionableRevenue,
        stripeEventId: event.eventId,
      })
      .onConflictDoNothing()
      .returning({ id: commissionEntries.id });
    if (inserted.length === 0) {
      return { result: "skipped", reason: "already_earned", referralId: referral.id, decision };
    }

    await tx.insert(commissionEntryItems).values({
      entryId: plan.entry.id,
      position: 0,
      stripeProductId: event.productId,
      amount: event.amountMinor,
      eligible: true,
    });

    // Refunds (including multiple partial refunds) may have been delivered before their payment.
    const priorRefunds = await tx
      .select({
        id: billingProviderEvents.id,
        reason: billingProviderEvents.refundReason,
        provider: billingProviderEvents.provider,
        amountMinor: billingProviderEvents.refundAmountMinor,
      })
      .from(billingProviderEvents)
      .where(
        and(inArray(billingProviderEvents.refundedPaymentKey, samePaymentKeys(event.paymentKey))),
      )
      .orderBy(asc(billingProviderEvents.receivedAt));
    let refunded: CanonicalOutcome | null = null;
    for (const refund of priorRefunds) {
      const reversal = await reverseEarning(tx, {
        paymentKey: event.paymentKey,
        reason: refund.reason ?? "refund",
        eventId: refund.id,
        now: input.now,
        reversible:
          refund.provider === "apple_iap" || refund.reason === "revenuecat_app_store_refund",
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
      entryId: plan.entry.id,
      amount: plan.entry.amount,
      currency: plan.entry.currency,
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

  return { ...outcome, ...event.extraOutcome };
}

/**
 * Deduplicates an inbound/pulled canonical event in `billing_provider_events`, applies it through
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
    .insert(billingProviderEvents)
    .values({
      id: event.eventId,
      provider: event.provider,
      eventType: event.eventType,
      environment: event.environment,
      transactionId,
      originalTransactionId,
      status: "received",
      // Kept for a payment recorded later: a whole refund, or an incremental one with its amount
      // (a cumulative share is read again from the order).
      ...(event.kind === "transaction.refunded" && (!event.refunded || event.refunded.incremental)
        ? {
            refundedPaymentKey: event.paymentKey,
            refundReason: event.reason,
            refundAmountMinor: event.refunded?.amountMinor ?? null,
          }
        : {}),
    })
    // A delivery that failed is processed again when the provider redelivers it; anything
    // else already recorded is a duplicate.
    .onConflictDoUpdate({
      target: billingProviderEvents.id,
      set: { status: "received", error: null },
      setWhere: eq(billingProviderEvents.status, "failed"),
    })
    .returning({ id: billingProviderEvents.id });

  if (inserted.length === 0) {
    return { duplicate: true, outcome: { result: "duplicate" } };
  }

  try {
    const outcome = await applyCanonicalBillingEvent(input);
    await input.db
      .update(billingProviderEvents)
      .set({
        status: outcome.result === "ignored" ? "ignored" : "processed",
        outcome,
        error: null,
        processedAt: input.now,
      })
      .where(eq(billingProviderEvents.id, event.eventId));
    return { duplicate: false, outcome };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await input.db
      .update(billingProviderEvents)
      .set({ status: "failed", error: message })
      .where(eq(billingProviderEvents.id, event.eventId));
    throw error;
  }
}
