import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { commissionEntries, referrals } from "~/server/db/schema/index";
import { balances } from "~/server/services/ledger";
import { payableSummary } from "~/server/services/queries";
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

const NOW = new Date("2026-06-10T08:00:00.000Z");
// Two commissions of 2 billion dong (about $80k each): each fits a 32-bit column, the total does not.
const AMOUNT = 2_000_000_000;

describe("ledger totals past 2^31 minor units", () => {
  let db: Database;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    const programId = await createProgramForTest(db);
    const partnerId = await createPartnerForTest(db, programId);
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
        currency: "vnd",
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

  it("balances add up without overflowing", async () => {
    expect(await balances(db)).toEqual([
      { currency: "vnd", pending: 0, approved: 2 * AMOUNT, paid: 0 },
    ]);
  });

  it("the payable summary adds up without overflowing", async () => {
    expect(await payableSummary(db)).toEqual([
      { currency: "vnd", amount: 2 * AMOUNT, partners: 1 },
    ]);
  });
});
