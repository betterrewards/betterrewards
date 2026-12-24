import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { commissionEntries, partners, payouts, referrals } from "~/server/db/schema/index";
import { balances } from "~/server/services/ledger";
import { createPayoutBatch } from "~/server/services/payouts";
import { payableSummary } from "~/server/services/queries";
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

const NOW = new Date("2026-06-10T08:00:00.000Z");
// IDR has two decimals: a commission of IDR 30 million (about USD 1,800) is past 2^31 already.
const AMOUNT = 3_000_000_000;

describe("amounts past 2^31 minor units", () => {
  let db: Database;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    const programId = await createProgramForTest(db);
    const partnerId = await createPartnerForTest(db, programId);
    await db.update(partners).set({ externalId: "acct_large" });
    await db.insert(referrals).values({
      id: "ref_large",
      partnerId,
      customerKey: "cus_large",
      source: "manual",
    });
    for (const id of ["ce_large_1", "ce_large_2"]) {
      await db.insert(commissionEntries).values({
        id,
        partnerId,
        referralId: "ref_large",
        programId,
        kind: "earning",
        amount: AMOUNT,
        commissionableRevenue: 10 * AMOUNT,
        currency: "idr",
        state: "pending",
        availableAt: NOW,
        paymentKey: `pi_${id}`,
      });
      await db
        .update(commissionEntries)
        .set({ state: "approved", approvedAt: NOW })
        .where(eq(commissionEntries.id, id));
    }
  });

  afterAll(async () => {
    await drop();
  });

  it("an entry keeps its exact amount and revenue", async () => {
    const [entry] = await db.select().from(commissionEntries);
    expect(entry).toMatchObject({ amount: AMOUNT, commissionableRevenue: 10 * AMOUNT });
  });

  it("balances add up without overflowing", async () => {
    expect(await balances(db)).toEqual([
      { currency: "idr", pending: 0, approved: 2 * AMOUNT, paid: 0 },
    ]);
  });

  it("the payable summary adds them up and a payout batch pays them", async () => {
    expect(await payableSummary(db)).toEqual([
      { currency: "idr", amount: 2 * AMOUNT, partners: 1 },
    ]);
    await createPayoutBatch(db, { actorUserId: null, now: NOW });
    expect(await db.select({ amount: payouts.amount }).from(payouts)).toEqual([
      { amount: 2 * AMOUNT },
    ]);
  });
});
