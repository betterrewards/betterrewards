import { partnerSummaryResponseSchema } from "@betterrewards/protocol";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  clicks,
  commissionEntries,
  partners,
  payoutBatches,
  payouts,
  referrals,
  settings,
  users,
} from "~/server/db/schema/index";
import { getPartnerSummaryForNetwork } from "~/server/services/network";
import { createPartner } from "~/server/services/partners";
import { createProgram } from "~/server/services/programs";
import { createTestDatabase, hasTestDatabase } from "../helpers/test-db";

const NOW = new Date("2026-06-10T08:00:00.000Z");
const PROFILE_ID = "pro_summary";
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

describe.skipIf(!hasTestDatabase)("network real-time partner summary", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let partnerId: string;
  let secondPartnerId: string;

  async function createMembership(programId: string) {
    const id = await createPartner(
      db,
      null,
      {
        name: "Summary Partner",
        email: "summary@example.com",
        programId,
        externalId: null,
        approve: true,
      },
      "usr_owner",
      NOW,
    );
    await db.update(partners).set({ networkProfileId: PROFILE_ID }).where(eq(partners.id, id));
    return id;
  }

  async function addCommission(input: {
    id: string;
    referralId: string;
    currency: string;
    amount: number;
    state: "approved" | "paid";
  }) {
    await db.insert(commissionEntries).values({
      id: input.id,
      partnerId,
      referralId: input.referralId,
      kind: "earning",
      amount: input.amount,
      currency: input.currency,
      state: "pending",
      availableAt: NOW,
      paymentKey: `pi_${input.id}`,
    });
    await db
      .update(commissionEntries)
      .set({ state: "approved", approvedAt: NOW })
      .where(eq(commissionEntries.id, input.id));
    if (input.state === "paid") {
      await db
        .update(commissionEntries)
        .set({ state: "paid", paidAt: NOW })
        .where(eq(commissionEntries.id, input.id));
    }
  }

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db.insert(users).values([
      { id: "usr_owner", email: "owner@example.com", role: "owner" },
      { id: "usr_summary", email: "summary@example.com", role: "partner" },
    ]);
    await db
      .insert(settings)
      .values({ id: 1, payoutDay: 5, payoutMinimums: { usd: 5000, eur: 500 } })
      .onConflictDoUpdate({
        target: settings.id,
        set: { payoutDay: 5, payoutMinimums: { usd: 5000, eur: 500 } },
      });
    const program = (name: string) =>
      createProgram(
        db,
        null,
        {
          name,
          destinationUrl: "https://acme.example.com/",
          rate: { type: "percent", bps: 2000 },
          duration: { kind: "lifetime" },
          holdDays: 0,
          attributionWindowDays: 30,
          discount: null,
          eligibleStripeProductIds: [],
        },
        "usr_owner",
      );
    const programId = await program("Summary Program");
    const secondProgramId = await program("Second Summary Program");
    partnerId = await createMembership(programId);
    secondPartnerId = await createMembership(secondProgramId);

    await db.insert(clicks).values([
      {
        id: "clk_summary_recent_1",
        partnerId,
        code: "summary",
        source: "snippet",
        isBot: false,
        createdAt: daysAgo(1),
      },
      {
        id: "clk_summary_recent_2",
        partnerId,
        code: "summary",
        source: "short_link",
        isBot: false,
        createdAt: daysAgo(2),
      },
      {
        id: "clk_summary_bot",
        partnerId,
        code: "summary",
        source: "snippet",
        isBot: true,
        createdAt: daysAgo(1),
      },
      {
        id: "clk_summary_code",
        partnerId,
        code: "SUMMARY",
        source: "code",
        isBot: false,
        createdAt: daysAgo(1),
      },
      {
        id: "clk_summary_old",
        partnerId,
        code: "summary",
        source: "snippet",
        isBot: false,
        createdAt: daysAgo(31),
      },
      {
        id: "clk_summary_second",
        partnerId: secondPartnerId,
        code: "second",
        source: "snippet",
        isBot: false,
        createdAt: daysAgo(3),
      },
    ]);
    await db.insert(referrals).values([
      {
        id: "ref_summary_recent_1",
        partnerId,
        stripeCustomerId: "cus_summary_recent_1",
        source: "manual",
        createdAt: daysAgo(1),
      },
      {
        id: "ref_summary_recent_2",
        partnerId,
        stripeCustomerId: "cus_summary_recent_2",
        source: "manual",
        createdAt: daysAgo(10),
      },
      {
        id: "ref_summary_old",
        partnerId,
        stripeCustomerId: "cus_summary_old",
        source: "manual",
        createdAt: daysAgo(31),
      },
    ]);
    await addCommission({
      id: "ent_summary_approved_usd",
      referralId: "ref_summary_recent_1",
      currency: "usd",
      amount: 9000,
      state: "approved",
    });
    await addCommission({
      id: "ent_summary_paid_usd",
      referralId: "ref_summary_recent_1",
      currency: "usd",
      amount: 2000,
      state: "paid",
    });
    await addCommission({
      id: "ent_summary_approved_eur",
      referralId: "ref_summary_recent_1",
      currency: "eur",
      amount: 400,
      state: "approved",
    });

    const payoutRows = [
      {
        id: "pay_summary_pending_usd",
        batchId: "pob_summary_pending_usd",
        currency: "usd",
        amount: 4000,
        status: "pending",
        paidAt: null,
      },
      {
        id: "pay_summary_submitted_eur",
        batchId: "pob_summary_submitted_eur",
        currency: "eur",
        amount: 100,
        status: "submitted",
        paidAt: null,
      },
      {
        id: "pay_summary_usd_1",
        batchId: "pob_summary_usd_1",
        currency: "usd",
        amount: 1000,
        status: "paid",
        paidAt: new Date("2026-06-01T12:00:00.000Z"),
      },
      {
        id: "pay_summary_usd_2",
        batchId: "pob_summary_usd_2",
        currency: "usd",
        amount: 500,
        status: "paid",
        paidAt: new Date("2026-06-02T12:00:00.000Z"),
      },
      {
        id: "pay_summary_eur",
        batchId: "pob_summary_eur",
        currency: "eur",
        amount: 700,
        status: "paid",
        paidAt: new Date("2026-05-15T12:00:00.000Z"),
      },
      {
        id: "pay_summary_window_start",
        batchId: "pob_summary_window_start",
        currency: "usd",
        amount: 50,
        status: "paid",
        paidAt: new Date("2025-07-01T00:00:00.000Z"),
      },
      {
        id: "pay_summary_too_old",
        batchId: "pob_summary_too_old",
        currency: "usd",
        amount: 900,
        status: "paid",
        paidAt: new Date("2025-06-30T23:59:59.999Z"),
      },
      {
        id: "pay_summary_failed",
        batchId: "pob_summary_failed",
        currency: "usd",
        amount: 800,
        status: "failed",
        paidAt: new Date("2026-06-03T12:00:00.000Z"),
      },
    ] as const;
    await db.insert(payoutBatches).values(payoutRows.map((row) => ({ id: row.batchId })));
    await db.insert(payouts).values(payoutRows.map((row) => ({ ...row, partnerId })));
  });

  afterAll(async () => {
    await drop?.();
  });

  it("reports exact activity, payable balances and UTC paid-month history per membership", async () => {
    const summary = await getPartnerSummaryForNetwork(db, {}, PROFILE_ID, NOW);
    expect(summary).not.toBeNull();
    expect(partnerSummaryResponseSchema.parse(summary)).toEqual(summary);
    expect(summary).toMatchObject({ profileId: PROFILE_ID, nextPayoutOn: "2026-07-05" });

    const membership = summary?.memberships.find((row) => row.partnerId === partnerId);
    expect(membership).toMatchObject({
      stats: { clicks30d: 2, customers30d: 2, clicksTotal: 3, customersTotal: 3 },
      nextPayout: [
        { currency: "eur", payable: 300, minimum: 500, ready: false },
        { currency: "usd", payable: 5000, minimum: 5000, ready: true },
      ],
      paidByMonth: [
        { month: "2025-07", currency: "usd", amount: 50 },
        { month: "2026-05", currency: "eur", amount: 700 },
        { month: "2026-06", currency: "usd", amount: 1500 },
      ],
    });
    expect(membership?.balances).toEqual([
      { currency: "eur", pending: 0, approved: 400, paid: 0 },
      { currency: "usd", pending: 0, approved: 9000, paid: 2000 },
    ]);

    const second = summary?.memberships.find((row) => row.partnerId === secondPartnerId);
    expect(second).toMatchObject({
      stats: { clicks30d: 1, customers30d: 0, clicksTotal: 1, customersTotal: 0 },
      nextPayout: [],
      paidByMonth: [],
    });
  });
});
