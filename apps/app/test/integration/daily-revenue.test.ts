import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { commissionEntries, referrals } from "~/server/db/schema/index";
import { dailyReport } from "~/server/services/instance-info";
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

const dayAt = (date: string, hour: number) =>
  new Date(`${date}T${String(hour).padStart(2, "0")}:00:00.000Z`);
const day = (hour: number) => dayAt("2026-12-01", hour);
const nextDay = (hour: number) => dayAt("2026-12-02", hour);

/** Daily report revenue: earnings created that day, reversals and voids, both USD and JPY. */
describe("daily report revenue", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let partnerId = "";
  let programId = "";

  async function referral(id: string, customerKey: string) {
    await db.insert(referrals).values({
      id,
      partnerId,
      customerKey,
      source: "manual",
      createdAt: new Date("2026-11-30T12:00:00.000Z"),
    });
    return id;
  }

  async function earning(input: {
    id: string;
    referralId: string;
    currency: string;
    amount: number;
    revenue: number;
    at: Date;
    test?: boolean;
  }) {
    await db.insert(commissionEntries).values({
      id: input.id,
      partnerId,
      referralId: input.referralId,
      programId,
      kind: "earning",
      test: input.test ?? false,
      amount: input.amount,
      commissionableRevenue: input.revenue,
      currency: input.currency,
      state: "pending",
      availableAt: input.at,
      paymentKey: `pay_${input.id}`,
      createdAt: input.at,
    });
  }

  async function reversal(input: {
    id: string;
    earningId: string;
    referralId: string;
    currency: string;
    amount: number;
    at: Date;
  }) {
    await db.insert(commissionEntries).values({
      id: input.id,
      partnerId,
      referralId: input.referralId,
      programId,
      kind: "reversal",
      amount: input.amount,
      currency: input.currency,
      state: "pending",
      availableAt: input.at,
      reversesEntryId: input.earningId,
      createdAt: input.at,
    });
  }

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    programId = await createProgramForTest(db);
    partnerId = await createPartnerForTest(db, programId);

    const rA = await referral("ref_rev_a", "cus_rev_a");
    const rB = await referral("ref_rev_b", "cus_rev_b");
    const rC = await referral("ref_rev_c", "cus_rev_c");
    const rJ = await referral("ref_rev_j", "cus_rev_j");

    // A: plain USD earning.
    await earning({
      id: "ce_rev_a",
      referralId: rA,
      currency: "usd",
      amount: 1_000,
      revenue: 10_000,
      at: day(9),
    });
    // B: partially reversed then voided the same day: its reversal counts its share, and the
    // void only counts the rest, never both in full.
    await earning({
      id: "ce_rev_b",
      referralId: rB,
      currency: "usd",
      amount: 500,
      revenue: 5_000,
      at: day(10),
    });
    await reversal({
      id: "ce_rev_b_r1",
      earningId: "ce_rev_b",
      referralId: rB,
      currency: "usd",
      amount: -200,
      at: day(11),
    });
    await db
      .update(commissionEntries)
      .set({ state: "void", voidedAt: day(12), voidReason: "manual" })
      .where(eq(commissionEntries.id, "ce_rev_b"));

    // C: partially reversed the next day.
    await earning({
      id: "ce_rev_c",
      referralId: rC,
      currency: "usd",
      amount: 2_000,
      revenue: 20_000,
      at: day(13),
    });
    await reversal({
      id: "ce_rev_c_r1",
      earningId: "ce_rev_c",
      referralId: rC,
      currency: "usd",
      amount: -400,
      at: nextDay(9),
    });

    // JPY earning: no reversal.
    await earning({
      id: "ce_rev_j",
      referralId: rJ,
      currency: "jpy",
      amount: 900,
      revenue: 9_000,
      at: day(14),
    });
    // A purchase in the provider's test mode, voided again: neither is part of any day.
    const rT = await referral("ref_rev_t", "cus_rev_t");
    await earning({
      id: "ce_rev_t",
      referralId: rT,
      currency: "usd",
      amount: 7_000,
      revenue: 70_000,
      at: day(15),
      test: true,
    });
    await db
      .update(commissionEntries)
      .set({ state: "void", voidedAt: day(16), voidReason: "manual" })
      .where(eq(commissionEntries.id, "ce_rev_t"));
  });

  afterAll(async () => {
    await drop();
  });

  it("reports revenue and reversed revenue per currency for the day earned", async () => {
    const report = await dailyReport(db, new Date("2026-12-01T00:00:00.000Z"));
    expect(report.commissions).toEqual([
      {
        currency: "jpy",
        earned: 900,
        paid: 0,
        revenue: 9_000,
        revenue_reversed: 0,
      },
      {
        currency: "usd",
        earned: 3_500,
        paid: 0,
        revenue: 35_000,
        revenue_reversed: 5_000,
      },
    ]);
  });

  it("reports the next day's partial reversal even with no revenue that day", async () => {
    const report = await dailyReport(db, new Date("2026-12-02T00:00:00.000Z"));
    expect(report.commissions).toEqual([
      {
        currency: "usd",
        earned: 0,
        paid: 0,
        revenue: 0,
        revenue_reversed: 4_000,
      },
    ]);
  });
});
