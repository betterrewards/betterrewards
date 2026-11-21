import type { EntryState } from "./types";

// pending -> approved (hold elapsed) -> paid (included in a confirmed payout)
// pending -> void (fully refunded or disputed while still pending)
// approved -> void (manual owner decision, e.g. fraud; refunds never do this, decision Q4)
const TRANSITIONS: Record<EntryState, readonly EntryState[]> = {
  pending: ["approved", "void"],
  approved: ["paid", "void"],
  paid: [],
  void: [],
};

export function canTransition(from: EntryState, to: EntryState): boolean {
  return TRANSITIONS[from].includes(to);
}

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: EntryState,
    readonly to: EntryState,
  ) {
    super(`Illegal ledger state transition: ${from} -> ${to}`);
    this.name = "InvalidTransitionError";
  }
}

export function assertTransition(from: EntryState, to: EntryState): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}
