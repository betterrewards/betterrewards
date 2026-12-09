import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { commissionEntries, programs, referrals, settings, users } from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { liveDiscountProgramIds } from "~/server/services/discount-live";
import { approveEntryNow } from "~/server/services/ledger";
import { announceReadyApplications, savePartnerProfile } from "~/server/services/onboarding";
import { applyToProgram, createPartner } from "~/server/services/partners";
import { createProgram } from "~/server/services/programs";
import { createTestDatabase, hasTestDatabase } from "../helpers/test-db";

// Behaviour added after the walkthrough of the owner and partner journeys.

const programInput = (name: string, slug: string) => ({
  name,
  slug,
  destinationUrl: "https://lumen.example/",
  rate: { type: "percent" as const, bps: 2000 },
  duration: { kind: "fixed_months" as const, months: 12 },
  holdDays: 30,
  attributionWindowDays: 90,
  discount: null,
  eligibleStripeProductIds: [] as string[],
});

describe.skipIf(!hasTestDatabase)("walkthrough fixes", () => {
  let db: Database;
  let drop: () => Promise<void>;
  const sentJobs: { queue: string; data: unknown }[] = [];
  const jobs: JobSender = {
    send: async (queue, data) => {
      sentJobs.push({ queue, data });
      return null;
    },
  };

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db.insert(users).values({ id: "usr_owner", email: "owner@lumen.example", role: "owner" });
    await db.update(settings).set({ businessName: "Lumen" });
  });
  afterAll(async () => drop?.());

  it("promises a customer discount only once something can give it", async () => {
    const id = await createProgram(db, null, programInput("Plain", "plain"), "usr_owner");
    await db.update(programs).set({ discountBps: 1000 }).where(eq(programs.id, id));
    const read = async () => {
      const [row] = await db.select().from(programs).where(eq(programs.id, id));
      return liveDiscountProgramIds(db, row ? [row] : []);
    };
    // RevenueCat-only: a discount is configured but nothing creates it.
    expect((await read()).has(id)).toBe(false);
    // An offer the owner set up in the store for their own paywall makes it real.
    await db.update(programs).set({ appleOfferId: "lumen_ref_10" }).where(eq(programs.id, id));
    expect((await read()).has(id)).toBe(true);
  });

  it("tells the owner about an application only once its profile is complete", async () => {
    const programId = await createProgram(
      db,
      null,
      programInput("Creators", "creators"),
      "usr_owner",
    );
    await db
      .insert(users)
      .values({ id: "usr_deer", email: "deer@creator.example", role: "partner" });
    await applyToProgram(db, null, {
      userId: "usr_deer",
      email: "deer@creator.example",
      programSlug: "creators",
      name: "小鹿",
      note: null,
    });
    sentJobs.length = 0;
    // Manual review, no channel yet: the owner would open a half-filled application.
    expect(await announceReadyApplications(db, jobs, "usr_deer")).toBe(0);
    expect(sentJobs).toHaveLength(0);
    // One channel is enough (no bio, no proof unless the owner asks for it).
    await savePartnerProfile(db, "usr_deer", {
      displayName: "小鹿",
      bio: "",
      channels: [{ kind: "xiaohongshu", url: "https://www.xiaohongshu.com/user/profile/xiaolu" }],
      proofLinks: [],
    });
    expect(await announceReadyApplications(db, jobs, "usr_deer")).toBe(1);
    expect(sentJobs[0]?.data).toMatchObject({ type: "partner_applied" });
    expect(programId).toBeTruthy();
  });

  it("approving early takes the refund already recorded against it along", async () => {
    const programId = await createProgram(db, null, programInput("Early", "early"), "usr_owner");
    const partnerId = await createPartner(
      db,
      null,
      { name: "Pat", email: "pat@example.com", programId, externalId: null, approve: true },
      "usr_owner",
    );
    await db.insert(referrals).values({
      id: "ref_early",
      partnerId,
      stripeCustomerId: "rc:fan_3",
      source: "click",
    });
    const later = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await db.insert(commissionEntries).values([
      {
        id: "ent_earning",
        partnerId,
        referralId: "ref_early",
        programId,
        kind: "earning",
        amount: 1199,
        currency: "usd",
        availableAt: later,
        paymentKey: "rc:t3",
      },
      {
        id: "ent_refund",
        partnerId,
        referralId: "ref_early",
        programId,
        kind: "reversal",
        amount: -1199,
        currency: "usd",
        availableAt: later,
        reversesEntryId: "ent_earning",
      },
    ]);
    await approveEntryNow(db, "ent_earning", "usr_owner");
    const rows = await db
      .select({ id: commissionEntries.id, state: commissionEntries.state })
      .from(commissionEntries)
      .where(eq(commissionEntries.referralId, "ref_early"));
    // Both move together, so nothing refunded becomes payable.
    expect(rows.map((row) => row.state).toSorted()).toEqual(["approved", "approved"]);
    await expect(approveEntryNow(db, "ent_refund", "usr_owner")).rejects.toMatchObject({
      code: "invalid_state",
    });
  });
});
