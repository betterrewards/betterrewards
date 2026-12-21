import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { recordEarning } from "~/server/billing/ledger";
import type { Database } from "~/server/db/index";
import { pgErrorCode } from "~/server/db/errors";
import {
  auditEvents,
  partnerGroups,
  partners,
  referrals,
  users,
  webhookDeliveries,
  webhookEndpoints,
} from "~/server/db/schema/index";
import type { EmailMessage } from "~/server/email/mailer";
import { exportAccountData } from "~/server/services/account";
import { listPartnerMemberships, programTerms } from "~/server/services/instance-info";
import { sendNotification } from "~/server/services/notifications";
import {
  createPartnerGroup,
  deletePartnerGroup,
  listPartnerGroups,
  movePartnersToGroup,
  updatePartnerGroup,
} from "~/server/services/partner-groups";
import { setPartnerOverride } from "~/server/services/partners";
import { effectiveTerms, loadPartnerTerms } from "~/server/services/terms";
import { NOW } from "../helpers/clock";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { ledgerOf } from "../helpers/ledger";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";

// Partner groups (plan phase 2): a terms layer between the program's and each partner's own.
// Calculation reads it through loadPartnerTerms; partners never see the group or its name.

const ACTOR = "usr_owner";
const SECRET = "s".repeat(40);

const groupInput = (name: string) => ({
  name,
  rate: { type: "percent" as const, bps: 3000 },
  duration: null,
  holdDays: 7,
});

async function dbErrorCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return pgErrorCode(error);
  }
}

describe("partner groups", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let seq = 0;
  const sent: EmailMessage[] = [];
  const mailer = { send: async (message: EmailMessage) => void sent.push(message) };

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });

  beforeEach(async () => {
    await resetTestDatabase(db);
    await seedUser(db);
    sent.length = 0;
  });

  afterAll(async () => {
    await drop?.();
  });

  /** A 20% first-payment program (30-day hold) with one approved partner. */
  async function scenario() {
    const n = ++seq;
    const programId = await createProgramForTest(db, {
      name: `Program ${n}`,
      destinationUrl: "https://saas.example.com/",
      rate: { type: "percent", bps: 2000 },
      duration: { kind: "first_payment" },
      holdDays: 30,
      webProductIds: [],
    });
    const partnerId = await createPartnerForTest(db, programId, {
      name: "Group Partner",
      email: `group${n}@example.com`,
    });
    return { programId, partnerId };
  }

  it("layers partner over group over program, field by field", async () => {
    const { programId, partnerId } = await scenario();
    const groupId = await createPartnerGroup(db, { programId, ...groupInput("City Crew") }, ACTOR);
    await movePartnersToGroup(db, [partnerId], groupId, ACTOR);
    // The partner's own 0% beats the group's 30%; their own duration beats the program's.
    await setPartnerOverride(
      db,
      partnerId,
      {
        rate: { type: "percent", bps: 0 },
        duration: { kind: "fixed_months", months: 6 },
        holdDays: null,
      },
      ACTOR,
    );
    const terms = await loadPartnerTerms(db, partnerId);
    expect(terms?.override).toEqual({
      rate: { type: "percent", bps: 0 },
      duration: { kind: "fixed_months", months: 6 },
      holdDays: 7,
    });

    // No own override: the group's rate, with the program's first-payment-only duration.
    const other = await createPartnerForTest(db, programId, { email: "other@example.com" });
    await movePartnersToGroup(db, [other], groupId, ACTOR);
    const theirs = await effectiveTerms(db, [partnerId, other]);
    expect(theirs.get(partnerId)).toMatchObject({ rate: { type: "percent", bps: 0 }, holdDays: 7 });
    expect(theirs.get(other)).toEqual({
      partnerId: other,
      programId,
      rate: { type: "percent", bps: 3000 },
      duration: { kind: "first_payment" },
      holdDays: 7,
    });
  });

  it("a group with only hold days layers nothing else", async () => {
    const { programId, partnerId } = await scenario();
    const groupId = await createPartnerGroup(
      db,
      { programId, name: "Slow Crew", rate: null, duration: null, holdDays: 3 },
      ACTOR,
    );
    await movePartnersToGroup(db, [partnerId], groupId, ACTOR);
    expect((await loadPartnerTerms(db, partnerId))?.override).toEqual({ holdDays: 3 });
  });

  it("flat JPY amounts and 0% survive a save and reload", async () => {
    const { programId, partnerId } = await scenario();
    await setPartnerOverride(
      db,
      partnerId,
      { rate: { type: "flat", amount: 1500, currency: "JPY" }, duration: null, holdDays: null },
      ACTOR,
    );
    expect((await loadPartnerTerms(db, partnerId))?.override?.rate).toEqual({
      type: "flat",
      amount: 1500,
      currency: "jpy",
    });
    const groupId = await createPartnerGroup(
      db,
      {
        programId,
        name: "Yen Crew",
        rate: { type: "flat", amount: 2000, currency: "jpy" },
        duration: null,
        holdDays: 0,
      },
      ACTOR,
    );
    const [group] = await listPartnerGroups(db, programId);
    expect(group?.id).toBe(groupId);
    expect(group?.override).toEqual({
      rate: { type: "flat", amount: 2000, currency: "jpy" },
      holdDays: 0,
    });
  });

  it("names are unique per program ignoring case, and terms are validated", async () => {
    const { programId } = await scenario();
    const other = await scenario();
    await createPartnerGroup(db, { programId, ...groupInput("City Crew") }, ACTOR);
    await expect(
      createPartnerGroup(db, { programId, ...groupInput("city crew") }, ACTOR),
    ).rejects.toMatchObject({ code: "duplicate" });
    // The same name in another program is fine.
    await expect(
      createPartnerGroup(db, { programId: other.programId, ...groupInput("CITY CREW") }, ACTOR),
    ).resolves.toBeTruthy();
    await expect(
      createPartnerGroup(
        db,
        {
          programId,
          name: "Bad Terms",
          rate: { type: "percent", bps: 10_001 },
          duration: null,
          holdDays: null,
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: "invalid_terms" });
    await expect(
      createPartnerGroup(
        db,
        { programId, name: "   ", rate: null, duration: null, holdDays: null },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: "invalid_name" });
    await expect(
      createPartnerGroup(
        db,
        { programId: "prg_missing", name: "Nowhere", rate: null, duration: null, holdDays: null },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("renaming into a taken name fails, and counts members", async () => {
    const { programId, partnerId } = await scenario();
    const first = await createPartnerGroup(db, { programId, ...groupInput("First") }, ACTOR);
    const second = await createPartnerGroup(db, { programId, ...groupInput("Second") }, ACTOR);
    await movePartnersToGroup(db, [partnerId], second, ACTOR);
    await expect(
      updatePartnerGroup(
        db,
        second,
        { name: "first", rate: null, duration: null, holdDays: null },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: "duplicate" });
    const groups = await listPartnerGroups(db, programId);
    expect(groups.find((g) => g.id === first)?.memberCount).toBe(0);
    expect(groups.find((g) => g.id === second)?.memberCount).toBe(1);
    expect(groups.find((g) => g.id === second)?.effective).toEqual({
      rate: { type: "percent", bps: 3000 },
      duration: { kind: "first_payment" },
      holdDays: 7,
    });
  });

  it("the bulk move is one transaction: mixed programs or a missing partner moves nobody", async () => {
    const a = await scenario();
    const b = await scenario();
    const groupA = await createPartnerGroup(
      db,
      { programId: a.programId, ...groupInput("A Crew") },
      ACTOR,
    );
    const groupB = await createPartnerGroup(
      db,
      { programId: b.programId, ...groupInput("B Crew") },
      ACTOR,
    );
    await movePartnersToGroup(db, [a.partnerId], groupA, ACTOR);

    await expect(
      movePartnersToGroup(db, [a.partnerId, b.partnerId], null, ACTOR),
    ).rejects.toMatchObject({ code: "different_programs" });
    await expect(
      movePartnersToGroup(db, [a.partnerId, "ptr_missing"], null, ACTOR),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(movePartnersToGroup(db, [a.partnerId], groupB, ACTOR)).rejects.toMatchObject({
      code: "different_program",
    });
    await expect(
      movePartnersToGroup(db, [a.partnerId], "grp_missing", ACTOR),
    ).rejects.toMatchObject({ code: "not_found" });

    const [rowA] = await db.select().from(partners).where(eq(partners.id, a.partnerId));
    const [rowB] = await db.select().from(partners).where(eq(partners.id, b.partnerId));
    expect(rowA?.groupId).toBe(groupA);
    expect(rowB?.groupId).toBeNull();

    // And the database itself refuses a cross-program pair, bypassing the service.
    expect(
      await dbErrorCode(
        db.update(partners).set({ groupId: groupB }).where(eq(partners.id, a.partnerId)),
      ),
    ).toBe("23503");

    // A clean move writes one audit record per partner.
    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "partner.group_set"));
    expect(audits).toHaveLength(1);
    await movePartnersToGroup(db, [a.partnerId], null, ACTOR);
    const [rowAfter] = await db.select().from(partners).where(eq(partners.id, a.partnerId));
    expect(rowAfter?.groupId).toBeNull();
  });

  it("deleting a group moves members out, keeping their own override", async () => {
    const { programId, partnerId } = await scenario();
    const groupId = await createPartnerGroup(
      db,
      { programId, ...groupInput("Short Lived") },
      ACTOR,
    );
    await movePartnersToGroup(db, [partnerId], groupId, ACTOR);
    await setPartnerOverride(
      db,
      partnerId,
      { rate: { type: "percent", bps: 500 }, duration: null, holdDays: null },
      ACTOR,
    );
    await deletePartnerGroup(db, groupId, ACTOR);
    expect(await db.select().from(partnerGroups)).toHaveLength(0);
    const [row] = await db.select().from(partners).where(eq(partners.id, partnerId));
    expect(row?.groupId).toBeNull();
    expect((await loadPartnerTerms(db, partnerId))?.override).toEqual({
      rate: { type: "percent", bps: 500 },
    });
    await expect(deletePartnerGroup(db, groupId, ACTOR)).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("an earning after a move uses the new terms; one before is unchanged", async () => {
    const { programId, partnerId } = await scenario();
    const groupId = await createPartnerGroup(db, { programId, ...groupInput("Earners") }, ACTOR);
    const [referral] = await db
      .insert(referrals)
      .values({
        id: `ref_grp_${++seq}`,
        partnerId,
        customerKey: `cus_grp_${seq}`,
        source: "click",
      })
      .returning();
    const earn = (paymentKey: string, forReferral: typeof referrals.$inferSelect) =>
      db.transaction(async (tx) => {
        const terms = await loadPartnerTerms(tx, partnerId);
        return recordEarning(tx, {
          referral: forReferral,
          terms: terms!,
          payment: {
            paymentKey,
            currency: "usd",
            occurredAt: NOW,
            lineItems: [{ amount: 10_000, taxAmount: 0, productId: null }],
          },
          items: [{ productId: null, amount: 10_000, eligible: true }],
          eventId: `evt_${paymentKey}`,
          now: NOW,
        });
      });

    const beforeKey = `pay_grp_before_${seq}`;
    await earn(beforeKey, referral!);
    await movePartnersToGroup(db, [partnerId], groupId, ACTOR);
    // A new customer's first payment after the move (the program pays on first payments only).
    const [later] = await db
      .insert(referrals)
      .values({
        id: `ref_grp_later_${seq}`,
        partnerId,
        customerKey: `cus_grp_later_${seq}`,
        source: "click",
      })
      .returning();
    const afterKey = `pay_grp_after_${seq}`;
    await earn(afterKey, later!);

    const entries = await ledgerOf(db, { partnerId });
    // 20% of $100 before, the group's 30% after; the first entry keeps its amount and hold.
    // (Both share the fixed clock, so look them up by payment key, not by position.)
    const before = entries.find((e) => e.paymentKey === beforeKey);
    const after = entries.find((e) => e.paymentKey === afterKey);
    expect(before?.amount).toBe(2000);
    expect(after?.amount).toBe(3000);
    expect(before?.availableAt).toEqual(new Date(NOW.getTime() + 30 * 86_400_000));
    expect(after?.availableAt).toEqual(new Date(NOW.getTime() + 7 * 86_400_000));
  });

  it("the approval email states the terms in force and never the group", async () => {
    const { programId, partnerId } = await scenario();
    const groupId = await createPartnerGroup(
      db,
      {
        programId,
        name: "Secret River Crew",
        rate: { type: "percent", bps: 3000 },
        duration: { kind: "lifetime" },
        holdDays: 7,
      },
      ACTOR,
    );
    await movePartnersToGroup(db, [partnerId], groupId, ACTOR);
    // Their own duration (6 months) wins over the group's lifetime.
    await setPartnerOverride(
      db,
      partnerId,
      { rate: null, duration: { kind: "fixed_months", months: 6 }, holdDays: null },
      ACTOR,
    );
    expect(
      await sendNotification(
        { db, mailer, appUrl: "https://rewards.example.com" },
        { type: "partner_approved", partnerId },
      ),
    ).toBe(1);
    const mail = sent.at(-1);
    expect(mail?.text).toContain("30% · 6 months");
    expect(mail?.text).not.toContain("Secret River Crew");
    expect(JSON.stringify(mail)).not.toContain(groupId);
    expect(JSON.stringify(mail)).not.toContain("20%");
  });

  it("no partner-facing result carries the group: effective terms, export, Admin API", async () => {
    const { programId, partnerId } = await scenario();
    const groupId = await createPartnerGroup(
      db,
      {
        programId,
        name: "Secret River Crew",
        rate: { type: "percent", bps: 3000 },
        duration: null,
        holdDays: null,
      },
      ACTOR,
    );
    await movePartnersToGroup(db, [partnerId], groupId, ACTOR);

    const effective = JSON.stringify([...(await effectiveTerms(db, [partnerId])).values()]);
    expect(effective).not.toContain("Secret River Crew");
    expect(effective).not.toContain(groupId);
    expect(effective).not.toContain("groupId");

    const page = await listPartnerMemberships(db, { limit: 10 });
    expect(JSON.stringify(page)).not.toContain("Secret River Crew");
    expect(JSON.stringify(page)).not.toContain(groupId);

    // The Admin API's program terms stay the program's own.
    const programs = await programTerms(db, "https://rewards.example.com");
    expect(programs.find((p) => p.id === programId)?.rate).toEqual({ type: "percent", bps: 2000 });

    // The account export a partner downloads carries no group either.
    const [row] = await db.select().from(partners).where(eq(partners.id, partnerId));
    await db.insert(users).values({
      id: "usr_grp_partner",
      email: row?.email ?? "group@example.com",
      role: "partner",
    });
    await db.update(partners).set({ userId: "usr_grp_partner" }).where(eq(partners.id, partnerId));
    const exported = JSON.stringify(await exportAccountData(db, [SECRET], "usr_grp_partner"));
    expect(exported).not.toContain("Secret River Crew");
    expect(exported).not.toContain(groupId);
  });

  it("group moves and terms changes emit no partner.updated, like an override change", async () => {
    const { programId, partnerId } = await scenario();
    const groupId = await createPartnerGroup(db, { programId, ...groupInput("Quiet Crew") }, ACTOR);
    // The endpoint arrives after the partner was created, so any delivery is from what follows.
    await db.insert(webhookEndpoints).values({
      id: "whe_grp_quiet",
      url: "https://hooks.example.com/rewards",
      eventTypes: ["partner.updated"],
    });
    await movePartnersToGroup(db, [partnerId], groupId, ACTOR);
    await updatePartnerGroup(db, groupId, groupInput("Quiet Crew Renamed"), ACTOR);
    await setPartnerOverride(
      db,
      partnerId,
      { rate: { type: "percent", bps: 1000 }, duration: null, holdDays: null },
      ACTOR,
    );
    const deliveries = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, "whe_grp_quiet"));
    expect(deliveries).toHaveLength(0);
  });
});
