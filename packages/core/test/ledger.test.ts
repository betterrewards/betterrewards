import { describe, expect, it } from "vitest";
import {
  assertTransition,
  canTransition,
  createEarning,
  type EntryState,
  type LedgerEntry,
  planReversal,
  selectDueForApproval,
} from "../src/index";

const now = new Date("2026-06-15T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function earning(overrides: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    id: "ent_original",
    partnerId: "ptr_1",
    referralId: "ref_1",
    kind: "earning",
    amount: 10_000,
    currency: "usd",
    state: "pending",
    availableAt: new Date(now.getTime() + 30 * DAY),
    paymentKey: "pi_1",
    reversesEntryId: null,
    createdAt: now,
    ...overrides,
  };
}

function reversal(amount: number, overrides: Partial<LedgerEntry> = {}): LedgerEntry {
  return earning({
    id: `ent_rev_${amount}`,
    kind: "reversal",
    amount,
    paymentKey: null,
    reversesEntryId: "ent_original",
    ...overrides,
  });
}

describe("state machine", () => {
  const allowed: [EntryState, EntryState][] = [
    ["pending", "approved"],
    ["pending", "void"],
    ["approved", "paid"],
    ["approved", "void"],
  ];

  it("only moves forward", () => {
    const states: EntryState[] = ["pending", "approved", "paid", "void"];
    for (const from of states) {
      for (const to of states) {
        const expected = allowed.some(([a, b]) => a === from && b === to);
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(expected);
      }
    }
  });

  it("throws on an illegal transition", () => {
    expect(() => assertTransition("paid", "pending")).toThrow(/paid -> pending/);
    expect(() => assertTransition("void", "approved")).toThrow(/void -> approved/);
  });
});

describe("createEarning", () => {
  it("snapshots the hold period into availableAt", () => {
    const entry = createEarning({
      partnerId: "ptr_1",
      referralId: "ref_1",
      amount: 2500,
      currency: "USD",
      paymentKey: "pi_123",
      holdDays: 14,
      now,
    });
    expect(entry).toMatchObject({
      kind: "earning",
      amount: 2500,
      currency: "usd",
      state: "pending",
      paymentKey: "pi_123",
      reversesEntryId: null,
    });
    expect(entry.availableAt.toISOString()).toBe("2026-06-29T00:00:00.000Z");
    expect(entry.id).toMatch(/^ent_[0-9a-f]{32}$/);
  });

  it("rejects non-positive amounts", () => {
    expect(() =>
      createEarning({
        partnerId: "ptr_1",
        referralId: "ref_1",
        amount: 0,
        currency: "usd",
        paymentKey: "pi_1",
        holdDays: 0,
        now,
      }),
    ).toThrow(/positive/);
  });
});

describe("planReversal (refunds and chargebacks)", () => {
  // Ported from the predecessor's applyChargeRefund cases, re-expressed as append-only entries.
  it("reverses the refunded fraction of a pending earning as a new negative entry", () => {
    const plan = planReversal({
      earning: earning(),
      existingReversals: [],
      chargeAmount: 50_000,
      reversedAmount: 15_000,
      now,
    });
    expect(plan.action).toBe("reverse");
    if (plan.action !== "reverse") return;
    expect(plan.entry).toMatchObject({
      kind: "reversal",
      amount: -3_000,
      currency: "usd",
      state: "pending",
      partnerId: "ptr_1",
      referralId: "ref_1",
      reversesEntryId: "ent_original",
      paymentKey: null,
    });
    // Reversals mature with their original, so both are approved in the same run.
    expect(plan.entry.availableAt).toEqual(earning().availableAt);
  });

  it("only appends the delta on a second, cumulative refund", () => {
    const plan = planReversal({
      earning: earning(),
      existingReversals: [reversal(-3_000)],
      chargeAmount: 50_000,
      reversedAmount: 25_000,
      now,
    });
    expect(plan.action === "reverse" && plan.entry.amount).toBe(-2_000);
  });

  it("does nothing when a redelivered event carries no new refund", () => {
    expect(
      planReversal({
        earning: earning(),
        existingReversals: [reversal(-3_000)],
        chargeAmount: 50_000,
        reversedAmount: 15_000,
        now,
      }),
    ).toEqual({ action: "none", reason: "already_reversed" });
  });

  it("voids the earning and its pending reversals on a full refund", () => {
    expect(
      planReversal({
        earning: earning(),
        existingReversals: [reversal(-3_000)],
        chargeAmount: 50_000,
        reversedAmount: 50_000,
        now,
      }),
    ).toEqual({ action: "void", entryIds: ["ent_original", "ent_rev_-3000"] });
  });

  it("ignores refunds once the earning has left pending (decision Q4)", () => {
    for (const state of ["approved", "paid"] as const) {
      expect(
        planReversal({
          earning: earning({ state }),
          existingReversals: [],
          chargeAmount: 50_000,
          reversedAmount: 50_000,
          now,
        }),
      ).toEqual({ action: "none", reason: "frozen_after_approval" });
    }
  });

  it("ignores refunds for an already void earning", () => {
    expect(
      planReversal({
        earning: earning({ state: "void" }),
        existingReversals: [],
        chargeAmount: 50_000,
        reversedAmount: 10_000,
        now,
      }),
    ).toEqual({ action: "none", reason: "already_void" });
  });

  it("treats a zero-amount charge as fully reversed", () => {
    expect(
      planReversal({
        earning: earning(),
        existingReversals: [],
        chargeAmount: 0,
        reversedAmount: 0,
        now,
      }).action,
    ).toBe("void");
  });

  it("does not count void reversals as already reversed", () => {
    const plan = planReversal({
      earning: earning(),
      existingReversals: [reversal(-3_000, { state: "void" })],
      chargeAmount: 50_000,
      reversedAmount: 15_000,
      now,
    });
    expect(plan.action === "reverse" && plan.entry.amount).toBe(-3_000);
  });
});

describe("selectDueForApproval", () => {
  it("selects pending entries whose hold period has elapsed, including their reversals", () => {
    const due = new Date(now.getTime() + 30 * DAY);
    const entries = [
      earning(),
      reversal(-1_000),
      earning({ id: "ent_later", availableAt: new Date(due.getTime() + 1) }),
      earning({ id: "ent_void", state: "void" }),
      earning({ id: "ent_approved", state: "approved" }),
    ];
    expect(selectDueForApproval(entries, new Date(due.getTime() - 1))).toEqual([]);
    expect(selectDueForApproval(entries, due)).toEqual(["ent_original", "ent_rev_-1000"]);
  });
});
