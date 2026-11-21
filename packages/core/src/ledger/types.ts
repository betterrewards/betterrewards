/**
 * Commission ledger. Entries are append-only: amount, partner, currency and links never change.
 * Only `state` moves, and only forward (see states.ts). Corrections are new entries.
 */
export type EntryState = "pending" | "approved" | "paid" | "void";

export type EntryKind = "earning" | "reversal";

export type LedgerEntry = {
  id: string;
  partnerId: string;
  referralId: string;
  kind: EntryKind;
  /** Minor units. Earnings are positive, reversals negative. */
  amount: number;
  /** Lowercase ISO 4217. */
  currency: string;
  state: EntryState;
  /** When the hold period ends and a pending entry may be approved. */
  availableAt: Date;
  /** Stripe payment the earning was priced from (PaymentIntent/charge id). Unique for earnings. */
  paymentKey: string | null;
  /** For reversals: the earning being reversed. */
  reversesEntryId: string | null;
  createdAt: Date;
};
