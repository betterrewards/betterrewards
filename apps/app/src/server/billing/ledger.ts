import {
  createId,
  decideAttribution,
  firstEarnedAnchor,
  isSelfReferral,
  type LedgerEntry,
  type NormalizedPayment,
  planEarning,
  planReversal,
} from "@betterrewards/core";
import type { BillingProvider } from "../../lib/provider-ids";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Transaction as Tx } from "../db/index";
import { lockKey } from "../db/lock";
import {
  billingEvents,
  commissionEntries,
  commissionEntryItems,
  partners as partnerTable,
  referrals,
  users,
} from "../db/schema/index";
import { recordAudit } from "../services/audit";
import { loadAttributionPartners, type PartnerTerms } from "../services/terms";
import { enqueueWebhookEvent } from "../services/webhooks";

/**
 * The write side every billing integration shares: creating referrals, recording earnings,
 * reversing and restoring them. Stripe and the store integrations decide *when* to call these
 * from their own events; *how* a referral or a ledger entry is written lives only here, so a
 * rule change applies to every provider at once.
 */

export type LedgerOutcome = Record<string, unknown> & { result: string };
export type ReferralRow = typeof referrals.$inferSelect;
export type EntryRow = typeof commissionEntries.$inferSelect;

export function entryColumns(entry: LedgerEntry) {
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

export function toLedgerEntry(row: EntryRow): LedgerEntry {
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

// ---------------------------------------------------------------------------------------------
// Payment keys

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

/**
 * Whether two provider-prefixed customer keys refer to the same underlying subscription through
 * different integrations (e.g. `rc:<id>` vs `apple:<id>`). Keeps the original key stable instead
 * of thrashing `referrals.customer_key` between integrations.
 */
export function isCrossProviderCustomerKey(existingKey: string, incomingKey: string): boolean {
  const existingSep = existingKey.indexOf(":");
  const incomingSep = incomingKey.indexOf(":");
  if (existingSep <= 0 || incomingSep <= 0) return false;
  const existingPrefix = existingKey.slice(0, existingSep);
  const incomingPrefix = incomingKey.slice(0, incomingSep);
  return (
    existingPrefix !== incomingPrefix &&
    existingKey.slice(existingSep + 1) === incomingKey.slice(incomingSep + 1)
  );
}

/**
 * Serializes a payment's earning and its refunds: providers do not order their deliveries, and
 * without the lock a refund could look for the earning while a concurrent delivery is still
 * recording it, and both would miss each other. Every key of one payment takes the same lock.
 */
export async function lockPayment(tx: Tx, paymentKey: string): Promise<void> {
  const key = storePaymentId(paymentKey) ?? paymentKey;
  await tx.execute(sql`select pg_advisory_xact_lock(${lockKey(key)})`);
}

// ---------------------------------------------------------------------------------------------
// Referrals

export type NewReferralDecision = {
  partnerId: string;
  source: "click" | "promotion_code";
  clickId: string | null;
};

/**
 * Who a customer without a referral belongs to, from the click and promotion code the provider
 * reported (core's `decideAttribution`), refusing a partner who bought through their own link.
 */
export async function decideNewReferral(
  tx: Tx,
  input: {
    provider: BillingProvider;
    click: { clickId: string; partnerId: string; createdAt: Date } | null;
    promotionCodePartnerId: string | null;
    /** Compared with the partner's emails; never stored. */
    customerEmail?: string | null;
    occurredAt: Date;
  },
): Promise<{ kind: "new"; decision: NewReferralDecision } | { kind: "none"; reason: string }> {
  const partners = await loadAttributionPartners(
    tx,
    [input.promotionCodePartnerId, input.click?.partnerId].filter((id): id is string =>
      Boolean(id),
    ),
  );
  const decision = decideAttribution({
    existingReferral: null,
    promotionCodePartnerId: input.promotionCodePartnerId,
    click: input.click,
    partners,
    occurredAt: input.occurredAt,
  });
  if (decision.kind !== "new") {
    return { kind: "none", reason: decision.kind === "none" ? decision.reason : decision.kind };
  }
  if (await isBlockedSelfReferral(tx, input.provider, input.customerEmail, decision)) {
    return { kind: "none", reason: "self_referral" };
  }
  return { kind: "new", decision };
}

/** Whether the buyer is the partner themselves (by email), recording the block when so. */
async function isBlockedSelfReferral(
  tx: Tx,
  provider: BillingProvider,
  email: string | null | undefined,
  decision: NewReferralDecision,
): Promise<boolean> {
  const customerEmail = email?.trim() || null;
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
    data: { source: decision.source, provider },
  });
  return true;
}

/**
 * Creates the referral for a customer key (a concurrent delivery may have created it first:
 * either way the row is returned locked).
 */
export async function insertReferral(
  tx: Tx,
  input: {
    customerKey: string;
    decision: NewReferralDecision;
    /** Starts its own lineage (`root_referral_id`), for keys that rotate (store tokens). */
    ownRoot?: boolean;
    values?: Pick<
      typeof referrals.$inferInsert,
      "promotionCodeId" | "subscriptionStatus" | "subscriptionExpiresAt" | "nextSyncAt"
    >;
  },
): Promise<ReferralRow | null> {
  const id = createId("ref");
  await tx
    .insert(referrals)
    .values({
      id,
      ...(input.ownRoot ? { rootReferralId: id } : {}),
      partnerId: input.decision.partnerId,
      customerKey: input.customerKey,
      source: input.decision.source,
      clickId: input.decision.clickId,
      ...input.values,
    })
    .onConflictDoNothing({ target: [referrals.customerKey, referrals.tenantId] });

  const [created] = await tx
    .select()
    .from(referrals)
    .where(eq(referrals.customerKey, input.customerKey))
    .for("update");
  return created ?? null;
}

// ---------------------------------------------------------------------------------------------
// Earnings

/** One `commission_entry_items` row: what a line paid and whether it counted. */
export type EarningItem = { productId: string | null; amount: number; eligible: boolean };

/**
 * Records the commission for one payment of a referred customer. At most one earning per
 * payment, across every key the payment has (`samePaymentKeys`). `entry` is the recorded
 * earning, when there is one.
 */
export async function recordEarning(
  tx: Tx,
  input: {
    referral: ReferralRow;
    terms: PartnerTerms;
    payment: NormalizedPayment;
    items: readonly EarningItem[];
    eventId: string;
    now: Date;
  },
): Promise<{ outcome: LedgerOutcome; entry?: LedgerEntry }> {
  const { referral, terms, payment } = input;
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

  // An imported customer may have paid on the old platform long before this instance's first
  // earning: the duration window (and "first sale") starts at the earlier of the two.
  const anchor = firstEarnedAnchor(first?.createdAt, referral.earnedSince);
  const plan = planEarning({
    payment,
    partnerId: terms.partnerId,
    partnerStatus: terms.status,
    referralId: referral.id,
    firstEarnedAt: anchor,
    program: terms.program,
    override: terms.override,
    now: input.now,
  });
  if (plan.action === "skip") return { outcome: { result: "skipped", reason: plan.reason } };

  await lockPayment(tx, payment.paymentKey);
  const otherKeys = samePaymentKeys(payment.paymentKey).filter((key) => key !== payment.paymentKey);
  if (otherKeys.length > 0) {
    const [other] = await tx
      .select({ id: commissionEntries.id, paymentKey: commissionEntries.paymentKey })
      .from(commissionEntries)
      .where(
        and(
          eq(commissionEntries.kind, "earning"),
          inArray(commissionEntries.paymentKey, otherKeys),
        ),
      );
    if (other) {
      return {
        outcome: {
          result: "skipped",
          reason: "earned_through_another_integration",
          entryId: other.id,
          paymentKey: other.paymentKey,
        },
      };
    }
  }

  const [event] = await tx
    .select({ environment: billingEvents.environment })
    .from(billingEvents)
    .where(eq(billingEvents.id, input.eventId));
  // Every connector names live events "Production"; anything else is a test of some kind.
  const test = event !== undefined && event.environment !== "Production";
  const inserted = await tx
    .insert(commissionEntries)
    .values({
      ...entryColumns(plan.entry),
      programId: terms.programId,
      commissionableRevenue: plan.commissionableRevenue,
      sourceEventId: input.eventId,
      test,
    })
    .onConflictDoNothing()
    .returning({ id: commissionEntries.id });
  if (inserted.length === 0) return { outcome: { result: "skipped", reason: "already_earned" } };

  if (input.items.length > 0) {
    await tx.insert(commissionEntryItems).values(
      input.items.map((item, position) => ({
        entryId: plan.entry.id,
        position,
        productId: item.productId,
        amount: item.amount,
        eligible: item.eligible,
      })),
    );
  }
  // The event rides in this transaction: no earning, no notice; an earning always has one.
  const [partner] = await tx
    .select({ externalId: partnerTable.externalId })
    .from(partnerTable)
    .where(eq(partnerTable.id, terms.partnerId));
  await enqueueWebhookEvent(tx, {
    type: "commission.created",
    now: input.now,
    data: {
      entry_id: plan.entry.id,
      partner_id: terms.partnerId,
      partner_external_id: partner?.externalId ?? null,
      program_id: terms.programId,
      customer_id: referral.customerKey,
      first_sale: anchor === undefined,
      revenue: {
        amount: plan.commissionableRevenue,
        currency: payment.currency.trim().toLowerCase(),
      },
      commission: { amount: plan.entry.amount, currency: plan.entry.currency },
      available_at: Math.floor(plan.entry.availableAt.getTime() / 1000),
      test,
    },
  });
  return {
    outcome: { result: "earned", entryId: plan.entry.id, amount: plan.entry.amount },
    entry: plan.entry,
  };
}

// ---------------------------------------------------------------------------------------------
// Reversals

/** The payment's earning under any of its keys, locked so reversals append one at a time. */
export async function findEarningForUpdate(
  tx: Tx,
  paymentKey: string,
): Promise<EntryRow | undefined> {
  const [earning] = await tx
    .select()
    .from(commissionEntries)
    .where(
      and(
        eq(commissionEntries.kind, "earning"),
        inArray(commissionEntries.paymentKey, samePaymentKeys(paymentKey)),
      ),
    )
    .for("update");
  return earning;
}

export async function listReversals(tx: Tx, earningId: string): Promise<EntryRow[]> {
  return tx
    .select()
    .from(commissionEntries)
    .where(eq(commissionEntries.reversesEntryId, earningId));
}

/**
 * Brings an earning's reversals up to the share of its charge that was taken back: appends a
 * reversal for what is missing, or voids the earning when the whole charge is gone and
 * `voidWhenFull` (a final refund). Only while the earning is pending (decision #5).
 */
export async function applyReversal(
  tx: Tx,
  input: {
    earning: EntryRow;
    reversals?: readonly EntryRow[];
    chargeAmount: number;
    reversedAmount: number;
    voidWhenFull: boolean;
    /** The event the reversal is recorded under; null when it only re-applies the charge. */
    eventId: string | null;
    voidReason: string;
    now: Date;
  },
): Promise<LedgerOutcome> {
  const { earning } = input;
  const reversals = input.reversals ?? (await listReversals(tx, earning.id));
  const plan = planReversal({
    earning: toLedgerEntry(earning),
    existingReversals: reversals.map(toLedgerEntry),
    chargeAmount: input.chargeAmount,
    reversedAmount: input.reversedAmount,
    now: input.now,
    voidWhenFull: input.voidWhenFull,
  });
  if (plan.action === "none") {
    return {
      result: "skipped",
      reason: plan.reason,
      entryId: earning.id,
      referralId: earning.referralId,
    };
  }
  // Live reversals taken back before this event, as `planReversal` counted them.
  const alreadyReversed = reversals
    .filter((entry) => entry.state !== "void")
    .reduce((sum, entry) => sum - entry.amount, 0);
  // With the ledger change, in the same transaction — except eventId null, which only
  // re-applies a charge after a restore and announces nothing.
  const announceReversal = async (amount: number, full: boolean): Promise<void> => {
    if (input.eventId === null) return;
    let programId = earning.programId;
    if (!programId) {
      const [partner] = await tx
        .select({ programId: partnerTable.programId })
        .from(partnerTable)
        .where(eq(partnerTable.id, earning.partnerId));
      programId = partner?.programId ?? null;
    }
    await enqueueWebhookEvent(tx, {
      type: "commission.reversed",
      now: input.now,
      data: {
        entry_id: earning.id,
        partner_id: earning.partnerId,
        program_id: programId ?? "",
        commission: { amount, currency: earning.currency },
        reason: input.voidReason.includes("dispute") ? "dispute" : "refund",
        full,
      },
    });
  };

  if (plan.action === "reverse") {
    await tx.insert(commissionEntries).values({
      ...entryColumns(plan.entry),
      programId: earning.programId,
      sourceEventId: input.eventId,
      test: earning.test,
    });
    await announceReversal(
      plan.entry.amount,
      alreadyReversed - plan.entry.amount >= earning.amount,
    );
    return {
      result: "reversed",
      entryId: plan.entry.id,
      amount: plan.entry.amount,
      referralId: earning.referralId,
    };
  }
  await tx
    .update(commissionEntries)
    .set({ state: "void", voidReason: input.voidReason })
    .where(
      and(inArray(commissionEntries.id, plan.entryIds), eq(commissionEntries.state, "pending")),
    );
  const takenBack = earning.amount - alreadyReversed;
  await announceReversal(takenBack === 0 ? 0 : -takenBack, true);
  return { result: "voided", entryIds: plan.entryIds, referralId: earning.referralId };
}

/** Reversals still counted (pending or approved, not paid out). */
export function liveReversals(reversals: readonly EntryRow[]): EntryRow[] {
  return reversals.filter((entry) => entry.state === "pending" || entry.state === "approved");
}

/**
 * Gives a commission back when the money came back (a won dispute, a failed refund, a refund
 * the store reversed): voids the given reversals unless they were paid out already.
 */
export async function voidReversals(tx: Tx, ids: readonly string[], reason: string): Promise<void> {
  await tx
    .update(commissionEntries)
    .set({ state: "void", voidReason: reason })
    .where(
      and(
        inArray(commissionEntries.id, [...ids]),
        inArray(commissionEntries.state, ["pending", "approved"]),
      ),
    );
}
