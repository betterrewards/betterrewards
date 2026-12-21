import { describe, expect, it } from "vitest";
import { addUtcMonths, evaluateCommissionDuration, firstEarnedAnchor } from "../src/index";

const firstEarnedAt = new Date("2026-01-31T10:00:00.000Z");

describe("evaluateCommissionDuration", () => {
  it("always commissions the first payment", () => {
    for (const duration of [
      { kind: "first_payment" as const },
      { kind: "fixed_months" as const, months: 3 },
      { kind: "lifetime" as const },
    ]) {
      expect(
        evaluateCommissionDuration({ duration, firstEarnedAt: undefined, asOf: firstEarnedAt }),
      ).toEqual({ commissionable: true });
    }
  });

  it("first_payment: renewals do not commission", () => {
    expect(
      evaluateCommissionDuration({
        duration: { kind: "first_payment" },
        firstEarnedAt,
        asOf: new Date("2026-02-28T10:00:00.000Z"),
      }),
    ).toEqual({ commissionable: false, reason: "first_payment_only" });
  });

  it("lifetime: renewals always commission", () => {
    expect(
      evaluateCommissionDuration({
        duration: { kind: "lifetime" },
        firstEarnedAt,
        asOf: new Date("2036-01-31T10:00:00.000Z"),
      }),
    ).toEqual({ commissionable: true });
  });

  it("fixed_months: commissions strictly inside the window anchored on the first earning", () => {
    const duration = { kind: "fixed_months" as const, months: 1 };
    // Jan 31 + 1 month clamps to Feb 28 (2026 is not a leap year), like Stripe's billing anchor.
    expect(
      evaluateCommissionDuration({
        duration,
        firstEarnedAt,
        asOf: new Date("2026-02-28T09:59:59.999Z"),
      }),
    ).toEqual({ commissionable: true });
    expect(
      evaluateCommissionDuration({
        duration,
        firstEarnedAt,
        asOf: new Date("2026-02-28T10:00:00.000Z"),
      }),
    ).toEqual({ commissionable: false, reason: "fixed_duration_elapsed" });
  });
});

describe("firstEarnedAnchor", () => {
  const earnedSince = new Date("2025-06-15T00:00:00.000Z");

  it("is undefined when the customer is new everywhere", () => {
    expect(firstEarnedAnchor(undefined, undefined)).toBeUndefined();
    expect(firstEarnedAnchor(null, null)).toBeUndefined();
  });

  it("uses whichever source knows the earlier payment", () => {
    expect(firstEarnedAnchor(firstEarnedAt, earnedSince)).toEqual(earnedSince);
    expect(firstEarnedAnchor(earnedSince, firstEarnedAt)).toEqual(earnedSince);
    expect(firstEarnedAnchor(firstEarnedAt, null)).toEqual(firstEarnedAt);
    expect(firstEarnedAnchor(undefined, earnedSince)).toEqual(earnedSince);
  });

  it("an imported customer's window is measured from the old platform's first payment", () => {
    const anchor = firstEarnedAnchor(undefined, earnedSince);
    // fixed_months 12: a payment 11 months after the imported first payment still earns,
    // one 13 months after does not.
    expect(
      evaluateCommissionDuration({
        duration: { kind: "fixed_months", months: 12 },
        firstEarnedAt: anchor,
        asOf: new Date("2026-05-15T00:00:00.000Z"),
      }),
    ).toEqual({ commissionable: true });
    expect(
      evaluateCommissionDuration({
        duration: { kind: "fixed_months", months: 12 },
        firstEarnedAt: anchor,
        asOf: new Date("2026-07-15T00:00:00.000Z"),
      }),
    ).toEqual({ commissionable: false, reason: "fixed_duration_elapsed" });
    // And a first_payment-only program never pays an imported old customer again.
    expect(
      evaluateCommissionDuration({
        duration: { kind: "first_payment" },
        firstEarnedAt: anchor,
        asOf: new Date("2026-05-15T00:00:00.000Z"),
      }),
    ).toEqual({ commissionable: false, reason: "first_payment_only" });
  });
});

describe("addUtcMonths", () => {
  it("clamps to the last day of the target month", () => {
    expect(addUtcMonths(new Date("2028-01-31T00:00:00.000Z"), 1).toISOString()).toBe(
      "2028-02-29T00:00:00.000Z",
    );
    expect(addUtcMonths(new Date("2026-03-15T12:30:00.000Z"), 12).toISOString()).toBe(
      "2027-03-15T12:30:00.000Z",
    );
  });
});
