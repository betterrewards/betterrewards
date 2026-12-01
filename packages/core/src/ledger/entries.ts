import { normalizeCurrency } from "../shared/currency";
import { createId } from "../shared/ids";
import { addDays } from "../shared/time";
import type { LedgerEntry } from "./types";

export const ENTRY_ID_PREFIX = "ent";

export function createEarning(input: {
  partnerId: string;
  referralId: string;
  amount: number;
  currency: string;
  paymentKey: string;
  holdDays: number;
  now: Date;
}): LedgerEntry {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new RangeError("An earning amount must be a positive integer (minor units)");
  }
  return {
    id: createId(ENTRY_ID_PREFIX),
    partnerId: input.partnerId,
    referralId: input.referralId,
    kind: "earning",
    amount: input.amount,
    currency: normalizeCurrency(input.currency),
    state: "pending",
    availableAt: addDays(input.now, input.holdDays),
    paymentKey: input.paymentKey,
    reversesEntryId: null,
    createdAt: input.now,
  };
}

export type ReversalPlan =
  | { action: "reverse"; entry: LedgerEntry }
  | { action: "void"; entryIds: string[] }
  | { action: "none"; reason: "frozen_after_approval" | "already_void" | "already_reversed" };

/**
 * Plans the ledger effect of a refund or chargeback on the charge an earning was priced from.
 *
 * `reversedAmount` is cumulative (Stripe's `amount_refunded`, plus any disputed amount), so a
 * redelivered or later event computes the same target and only the missing delta is appended.
 * Only pending earnings are affected: once approved, refunds are recorded but ignored (Q4).
 */
export function planReversal(input: {
  earning: LedgerEntry;
  existingReversals: readonly LedgerEntry[];
  chargeAmount: number;
  reversedAmount: number;
  now: Date;
  /**
   * When the whole charge is reversed, void the earning (a refund: final). False appends a
   * reversal for it instead (a dispute: it can still be won, and void entries never come back).
   */
  voidWhenFull?: boolean;
}): ReversalPlan {
  const { earning } = input;
  if (earning.state === "void") return { action: "none", reason: "already_void" };
  if (earning.state !== "pending") return { action: "none", reason: "frozen_after_approval" };

  const fraction =
    input.chargeAmount > 0
      ? Math.min(1, Math.max(0, input.reversedAmount / input.chargeAmount))
      : 1;
  const target = Math.round(earning.amount * fraction);
  const liveReversals = input.existingReversals.filter((entry) => entry.state !== "void");

  if (target >= earning.amount && input.voidWhenFull !== false) {
    return { action: "void", entryIds: [earning.id, ...liveReversals.map((entry) => entry.id)] };
  }

  const alreadyReversed = liveReversals.reduce((sum, entry) => sum - entry.amount, 0);
  const delta = target - alreadyReversed;
  if (delta <= 0) return { action: "none", reason: "already_reversed" };

  return {
    action: "reverse",
    entry: {
      id: createId(ENTRY_ID_PREFIX),
      partnerId: earning.partnerId,
      referralId: earning.referralId,
      kind: "reversal",
      amount: -delta,
      currency: earning.currency,
      state: "pending",
      // Matures together with its earning, so the approval job approves (or nets) both at once.
      availableAt: earning.availableAt,
      paymentKey: null,
      reversesEntryId: earning.id,
      createdAt: input.now,
    },
  };
}

/** Ids of pending entries whose hold period has elapsed at `now`. */
export function selectDueForApproval(entries: readonly LedgerEntry[], now: Date): string[] {
  return entries
    .filter((entry) => entry.state === "pending" && entry.availableAt.getTime() <= now.getTime())
    .map((entry) => entry.id);
}
