import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { commissionEntries, partners, referrals } from "~/server/db/schema/index";
import { buildReport } from "~/server/services/network";
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

const NOW = new Date("2026-06-11T08:00:00.000Z");

/** The daily report's lifetime counts per network profile, across the profile's memberships. */
describe("network report partner counts", () => {
  let db: Database;
  let drop: () => Promise<void>;

  async function membership(programId: string, profileId: string | null, email: string) {
    const id = await createPartnerForTest(db, programId, { email });
    if (profileId) {
      await db.update(partners).set({ networkProfileId: profileId }).where(eq(partners.id, id));
    }
    return id;
  }

  /** A referred customer with one earning in the given state. */
  async function customer(
    partnerId: string,
    key: string,
    options: { ended?: boolean; state: "pending" | "approved" | "void" },
  ) {
    await db.insert(referrals).values({
      id: `ref_${key}`,
      partnerId,
      customerKey: `cus_${key}`,
      source: "manual",
      subscriptionEndedAt: options.ended ? NOW : null,
    });
    await db.insert(commissionEntries).values({
      id: `ce_${key}`,
      partnerId,
      referralId: `ref_${key}`,
      kind: "earning",
      amount: 500,
      currency: "usd",
      availableAt: NOW,
      paymentKey: `pi_${key}`,
    });
    if (options.state === "approved") {
      await db
        .update(commissionEntries)
        .set({ state: "approved", approvedAt: NOW })
        .where(eq(commissionEntries.id, `ce_${key}`));
    }
    if (options.state === "void") {
      await db
        .update(commissionEntries)
        .set({ state: "void", voidedAt: NOW, voidReason: "refund" })
        .where(eq(commissionEntries.id, `ce_${key}`));
    }
  }

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    const pro = await createProgramForTest(db, { name: "Pro" });
    const teams = await createProgramForTest(db, { name: "Teams" });
    // pro_a is in two programs; pro_b has no customers yet; the third partner is not on the network.
    const aPro = await membership(pro, "pro_a", "a@example.com");
    const aTeams = await membership(teams, "pro_a", "a@example.com");
    await membership(pro, "pro_b", "b@example.com");
    const direct = await membership(pro, null, "direct@example.com");
    await customer(aPro, "a1", { state: "approved" });
    await customer(aPro, "a2", { state: "pending" });
    await customer(aTeams, "a3", { ended: true, state: "void" });
    await customer(direct, "d1", { state: "approved" });
  });

  afterAll(async () => {
    await drop();
  });

  it("adds up a profile's programs, keeps profiles without customers and leaves others out", async () => {
    const report = await buildReport(db, "ins_test", new Date("2026-06-10T00:00:00.000Z"));
    expect(report.partners).toEqual([
      {
        profileId: "pro_a",
        referrals: 3,
        activeCustomers: 2,
        approvedCommissions: 1,
        voidedCommissions: 1,
      },
      {
        profileId: "pro_b",
        referrals: 0,
        activeCustomers: 0,
        approvedCommissions: 0,
        voidedCommissions: 0,
      },
    ]);
  });
});
