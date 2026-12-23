import { createClickId } from "@betterrewards/core";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  auditEvents,
  clicks,
  commissionEntries,
  partners,
  payoutBatches,
  payouts,
  programs,
  referralCodes,
  referrals,
  settings,
  billingEvents,
  users,
} from "~/server/db/schema/index";
import type { EmailMessage } from "~/server/email/mailer";
import { runPayoutScheduleJob, type JobDeps } from "~/server/jobs/index";
import { QUEUES } from "~/server/queue";
import { deleteAccount, exportAccountData, leaveProgram } from "~/server/services/account";
import { analyticsReport } from "~/server/services/analytics";
import { getAdminOnboardingStatus } from "~/server/services/onboarding";
import { installCheckCode, recordInstallCheck } from "~/server/services/install";
import { invitePartners, parseInviteLines } from "~/server/services/invites";
import { approveDue } from "~/server/services/ledger";
import { sendNotification } from "~/server/services/notifications";
import { getPayeeDetails, savePayeeDetails } from "~/server/services/payees";
import {
  markBatchPaid,
  markPayoutFailed,
  payoutBatchCsv,
  payoutPreview,
  queueMissingMethodEmails,
} from "~/server/services/payouts";
import { upcomingPayout } from "~/server/services/payout-timeline";
import { payoutBatchPaypalCsv } from "~/server/payout-providers/providers/paypal/batch-file";
import { listEntries, portalOverview } from "~/server/services/queries";
import { expectedPayoutDate } from "@betterrewards/core";
import { payoutStatement, statementHtml } from "~/server/services/statement";
import { processStripeEvent } from "~/server/billing/providers/stripe/process";
import { channelFromUrl, recordClick } from "~/server/tracking/clicks";
import { createTestDatabase } from "../helpers/test-db";
import { formatConversion } from "~/lib/format";
import { applyToProgram, setPartnerStatus } from "~/server/services/partners";
import {
  createPartnerForTest,
  createProgramForTest,
  programInput,
  seedUser,
} from "../helpers/factories";

const SECRET = "x".repeat(32);
const NOW = new Date("2026-06-10T08:00:00.000Z");

describe("partner and owner journeys", () => {
  let db: Database;
  let drop: () => Promise<void>;
  const now = NOW;
  const sent: EmailMessage[] = [];
  const mail = () => ({
    db,
    mailer: { send: async (message: EmailMessage) => void sent.push(message) },
    appUrl: "https://rewards.example.com",
  });
  const queued: { queue: string; data: Record<string, unknown> }[] = [];
  const jobs = {
    send: async (queue: string, data: object) =>
      void queued.push({ queue, data: data as Record<string, unknown> }),
  };
  const baseProgram = programInput({
    destinationUrl: "https://www.saas.example.com/",
    holdDays: 0,
    webProductIds: [],
  });
  let programId = "";

  async function user(id: string, email: string) {
    await seedUser(db, { id, email, role: "partner", name: id });
  }
  async function partnerFor(
    email: string,
    userId: string | null,
    externalId: string | null = null,
  ) {
    // Idempotent per email: several tests need the same member to exist, in any order.
    const [existing] = await db
      .select({ id: partners.id })
      .from(partners)
      .where(and(eq(partners.programId, programId), eq(partners.email, email)));
    const id =
      existing?.id ??
      (await createPartnerForTest(db, programId, {
        name: email.split("@")[0] ?? email,
        email,
        externalId,
      }));
    if (userId) await db.update(partners).set({ userId }).where(eq(partners.id, id));
    return id;
  }
  /** A checkout paid through the partner's click. */
  async function checkout(partnerId: string, key: string, customerEmail: string) {
    const [code] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    const clickId = createClickId();
    await db.insert(clicks).values({
      id: clickId,
      partnerId,
      code: code?.code ?? "",
      source: "snippet",
      isBot: false,
      createdAt: new Date(now.getTime() - 1000),
    });
    const eventId = `evt_${key}`;
    await db.insert(billingEvents).values({
      id: eventId,
      eventType: "checkout.session.completed",
      provider: "stripe",
      environment: "Sandbox",
      providerCreatedAt: now,
      status: "received",
      payload: {
        id: eventId,
        type: "checkout.session.completed",
        created: Math.floor(now.getTime() / 1000),
        data: {
          object: {
            id: `cs_${key}`,
            mode: "payment",
            payment_status: "paid",
            payment_intent: `pi_${key}`,
            currency: "usd",
            customer: `cus_${key}`,
            client_reference_id: clickId,
            customer_details: { email: customerEmail },
            discounts: [],
            metadata: {},
          },
        },
      },
    });
    return processStripeEvent(
      {
        db,
        now: () => now,
        gateway: {
          listCheckoutLineItems: async () => [{ amount: 10_000, taxAmount: 0, productId: null }],
        } as never,
      },
      eventId,
    );
  }

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    await db
      .insert(settings)
      .values({ id: 1, businessName: "Acme" })
      .onConflictDoUpdate({
        target: [settings.tenantId, settings.id],
        set: { businessName: "Acme" },
      });
    programId = await createProgramForTest(db, { ...baseProgram, name: "Acme Pro" });
  });
  afterAll(async () => {
    await drop?.();
  });

  it("gives programs readable join links and refuses a taken one", async () => {
    const [program] = await db.select().from(programs).where(eq(programs.id, programId));
    expect(program?.slug).toBe("acme-pro");
    const second = await createProgramForTest(db, { ...baseProgram, name: "Acme Pro" });
    const [row] = await db.select().from(programs).where(eq(programs.id, second));
    expect(row?.slug).toMatch(/^acme-pro-[0-9a-f]{6}$/);
    await expect(
      createProgramForTest(db, { ...baseProgram, name: "Other", slug: "acme-pro" }),
    ).rejects.toMatchObject({ code: "slug_taken" });
  });

  it("does not pay a partner for buying through their own link", async () => {
    await user("usr_self", "self.buyer@example.com");
    const partnerId = await partnerFor("self.buyer@example.com", "usr_self");
    expect(await checkout(partnerId, "self", "Self.Buyer+shop@example.com")).toMatchObject({
      result: "unattributed",
      reason: "self_referral",
    });
    expect(await db.$count(commissionEntries, eq(commissionEntries.partnerId, partnerId))).toBe(0);
    expect(await db.$count(referrals, eq(referrals.partnerId, partnerId))).toBe(0);
    expect(await db.$count(auditEvents, eq(auditEvents.type, "referral.self_blocked"))).toBe(1);
    expect(await checkout(partnerId, "real", "customer@example.org")).toMatchObject({
      result: "earned",
    });
  });

  it("requires the partner agreement and records which version was accepted", async () => {
    await user("usr_terms", "terms@example.com");
    await db.update(settings).set({ partnerTerms: "No spam." });
    const [program] = await db.select().from(programs).where(eq(programs.id, programId));
    const input = {
      userId: "usr_terms",
      email: "terms@example.com",
      program: { slug: program?.slug ?? "" },
      name: "Terms",
      note: null,
    };
    await expect(applyToProgram(db, null, input)).rejects.toMatchObject({
      code: "terms_required",
    });
    const partner = await applyToProgram(db, null, { ...input, acceptedTerms: true });
    expect(partner.termsAcceptedAt).not.toBeNull();
    expect(partner.termsVersion).toMatch(/^[0-9a-f]{12}$/);

    await setPartnerStatus(db, null, partner.id, "rejected", "usr_owner", {
      reason: "Not a fit yet",
    });
    expect(
      await sendNotification(mail(), { type: "partner_rejected", partnerId: partner.id }),
    ).toBe(1);
    expect(sent.at(-1)?.text).toContain("Not a fit yet");
    await db.update(settings).set({ partnerTerms: null });
  });

  it("writes to a partner without an account in the language they applied in", async () => {
    const [program] = await db.select().from(programs).where(eq(programs.id, programId));
    const partner = await applyToProgram(db, null, {
      userId: null,
      email: "xiaolu@example.com",
      program: { slug: program?.slug ?? "" },
      name: "小鹿",
      note: null,
      locale: "zh",
    });
    await setPartnerStatus(db, null, partner.id, "rejected", "usr_owner");
    await sendNotification(mail(), { type: "partner_rejected", partnerId: partner.id });
    expect(sent.at(-1)?.to).toBe("xiaolu@example.com");
    expect(sent.at(-1)?.subject).toMatch(/[\u4e00-\u9fff]/);
  });

  it("holds partners with no payout method out of the batch, and tells them", async () => {
    await user("usr_paid", "paid@example.com");
    await user("usr_nomethod", "nomethod@example.com");
    const paid = await partnerFor("paid@example.com", "usr_paid");
    const noMethod = await partnerFor("nomethod@example.com", "usr_nomethod");
    const external = await partnerFor("external@example.com", null, "ext-1");
    await savePayeeDetails(db, SECRET, "usr_paid", {
      method: "paypal",
      details: "paid@paypal.example.com",
      legalName: "Paid Person Ltd",
      taxId: "DE123",
    });
    for (const [partner, key] of [
      [paid, "a"],
      [noMethod, "b"],
      [external, "c"],
    ] as const) {
      await checkout(partner, `pay_${key}`, `buyer-${key}@example.org`);
    }
    const approved = await approveDue(db, new Date(now.getTime() + 1000));
    expect(approved.map((row) => row.partnerId)).toEqual(expect.arrayContaining([paid, noMethod]));

    const preview = await payoutPreview(db);
    expect(preview.missingMethod.map((row) => row.partnerId)).toContain(noMethod);
    expect(preview.ready.map((row) => row.partnerId)).toEqual(
      expect.arrayContaining([paid, external]),
    );

    // The owner's payout day prepares the batch and emails those who are held back.
    await db.update(settings).set({ payoutDay: now.getUTCDate() > 28 ? 28 : now.getUTCDate() });
    queued.length = 0;
    const clock = new Date(now);
    if (now.getUTCDate() > 28) clock.setUTCDate(28);
    const { batchId } = await runPayoutScheduleJob({
      db,
      jobs,
      now: () => clock,
    } as unknown as JobDeps);
    expect(batchId).not.toBeNull();
    expect(queued.map((job) => job.data.type)).toEqual(
      expect.arrayContaining(["payout_batch_ready", "payout_method_needed"]),
    );
    expect(queued.every((job) => job.queue === QUEUES.notification)).toBe(true);
    const inBatch = await db
      .select()
      .from(payouts)
      .where(eq(payouts.batchId, batchId ?? ""));
    expect(inBatch.map((row) => row.partnerId)).not.toContain(noMethod);

    // Staff can manually remind a specific partner missing a payout method even after the batch ran.
    queued.length = 0;
    const reminded = await queueMissingMethodEmails(db, jobs, clock, {
      partnerId: noMethod,
      manual: true,
    });
    expect(reminded).toBe(1);
    expect(queued).toHaveLength(1);
    expect(queued[0]?.data).toMatchObject({ type: "payout_method_needed", partnerId: noMethod });

    const csv = await payoutBatchCsv(db, batchId ?? "", SECRET);
    expect(csv).toContain("Paid Person Ltd,DE123");

    // PayPal's upload file: only the PayPal payee, no header, one currency.
    const currency = inBatch[0]?.currency ?? "usd";
    const paypal = await payoutBatchPaypalCsv(db, {
      batchId: batchId ?? "",
      currency,
      authSecret: SECRET,
    });
    expect(paypal.rows).toBe(1);
    expect(paypal.skipped).toBe(inBatch.filter((row) => row.currency === currency).length - 1);
    expect(paypal.csv).toMatch(
      new RegExp(
        `^paid@paypal\\.example\\.com,[0-9.]+,${currency.toUpperCase()},[0-9a-f]{30},[^\\r\\n]*,PAYPAL\\r\\n$`,
      ),
    );

    // A failed payout returns to the balance and the partner hears why.
    const failing = inBatch.find((row) => row.partnerId === external);
    await markPayoutFailed(db, failing?.id ?? "", {
      error: "Account closed",
      actorUserId: "usr_owner",
      now,
    });
    expect(
      await sendNotification(mail(), { type: "payout_failed", payoutId: failing?.id ?? "" }),
    ).toBe(1);
    expect(sent.at(-1)?.text).toContain("Account closed");
    expect((await payoutPreview(db)).ready.map((row) => row.partnerId)).toContain(external);

    // One reference for the rest of the batch.
    const paidIds = await markBatchPaid(db, batchId ?? "", {
      reference: "WIRE-1",
      actorUserId: "usr_owner",
      now,
    });
    expect(paidIds).toHaveLength(inBatch.length - 1);
    const [batch] = await db
      .select()
      .from(payoutBatches)
      .where(eq(payoutBatches.id, batchId ?? ""));
    expect(batch?.status).toBe("completed");

    const paidPayout = inBatch.find((row) => row.partnerId === paid);
    const statement = await payoutStatement(db, SECRET, paidPayout?.id ?? "");
    expect(statement).toMatchObject({ partnerName: "Paid Person Ltd", taxId: "DE123" });
    expect(statementHtml(statement!)).toContain("WIRE-1");
    await db.update(settings).set({ payoutDay: null });
  });

  it("tells partners about their first sale, not every renewal", async () => {
    await user("usr_earn", "earn@example.com");
    const partnerId = await partnerFor("earn@example.com", "usr_earn");
    const first = await checkout(partnerId, "earn1", "new-customer@example.org");
    const before = sent.length;
    expect(
      await sendNotification(mail(), {
        type: "commission_earned",
        entryId: String(first.entryId),
      }),
    ).toBe(1);
    expect(sent.at(-1)?.subject).toContain("You earned");
    // No payout method yet: the email says where to add one.
    expect(sent.at(-1)?.text).toContain("/portal/account?program=");
    expect(sent).toHaveLength(before + 1);

    // The portal shows when that money will be paid, and partners never see Stripe ids.
    const [pending] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.id, String(first.entryId)));
    const upcoming = await upcomingPayout(db, {
      partnerId,
      payoutDay: 1,
      payoutMinimums: {},
      payable: {},
    });
    expect(upcoming).toMatchObject({
      amount: pending?.amount,
      payableOn: pending?.availableAt,
      paidOn: expectedPayoutDate(1, pending!.availableAt),
      belowMinimum: false,
    });
    expect(
      (
        await upcomingPayout(db, {
          partnerId,
          payoutDay: null,
          payoutMinimums: { [pending!.currency]: pending!.amount + 1 },
          payable: {},
        })
      )?.belowMinimum,
    ).toBe(true);

    // Regression: an entry clearing on the UTC calendar day before payoutDay (after 00:00 UTC)
    // lands in the next day's batch and must not be dropped by a 24h timestamp cutoff.
    await user("usr_cutoff", "cutoff@example.com");
    const cutoffPartnerId = await partnerFor("cutoff@example.com", "usr_cutoff");
    const dayBeforePayout = new Date("2026-11-30T15:00:00Z");
    await db.insert(commissionEntries).values({
      ...pending!,
      id: "ent_cutoff_regression",
      partnerId: cutoffPartnerId,
      paymentKey: "pi_cutoff_regression",
      availableAt: dayBeforePayout,
    } as typeof commissionEntries.$inferInsert);
    expect(
      await upcomingPayout(db, {
        partnerId: cutoffPartnerId,
        payoutDay: 1,
        payoutMinimums: {},
        payable: {},
      }),
    ).toMatchObject({
      amount: pending?.amount,
      payableOn: dayBeforePayout,
      paidOn: new Date("2026-12-01T00:00:00Z"),
      belowMinimum: false,
    });
    const [mine] = await listEntries(db, { partnerId, forPartner: true });
    expect(mine?.customerId).toBeNull();
    expect(mine?.products.every((name) => !name.startsWith("prod_"))).toBe(true);
    const [referral] = await db.select().from(referrals).where(eq(referrals.partnerId, partnerId));
    const [entry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.id, String(first.entryId)));
    const renewalId = "ent_renewal";
    await db.insert(commissionEntries).values({
      ...entry!,
      id: renewalId,
      paymentKey: "pi_renewal",
      referralId: referral?.id ?? "",
      createdAt: new Date(now.getTime() + 60_000),
    } as typeof commissionEntries.$inferInsert);
    expect(await sendNotification(mail(), { type: "commission_earned", entryId: renewalId })).toBe(
      0,
    );
  });

  it("puts the link and code in the welcome email", async () => {
    await user("usr_welcome", "welcome@example.com");
    const partnerId = await partnerFor("welcome@example.com", "usr_welcome");
    await sendNotification(mail(), { type: "partner_approved", partnerId });
    expect(sent.at(-1)?.text).toContain("https://www.saas.example.com/?via=welcome");
  });

  it("lets a partner leave and come back, but not be reinstated by the owner", async () => {
    await user("usr_leaver", "leaver@example.com");
    const partnerId = await partnerFor("leaver@example.com", "usr_leaver");
    await leaveProgram(db, null, "usr_leaver", programId, now);
    const [left] = await db.select().from(partners).where(eq(partners.id, partnerId));
    expect(left).toMatchObject({ status: "suspended" });
    expect(left?.leftAt).not.toBeNull();
    await expect(
      setPartnerStatus(db, null, partnerId, "approved", "usr_owner"),
    ).rejects.toMatchObject({ code: "partner_left" });

    const [program] = await db.select().from(programs).where(eq(programs.id, programId));
    const back = await applyToProgram(db, null, {
      userId: "usr_leaver",
      email: "leaver@example.com",
      program: { slug: program?.slug ?? "" },
      name: "Leaver",
      note: null,
    });
    expect(back).toMatchObject({ id: partnerId, status: "pending", leftAt: null });
  });

  it("exports the account, and deletes it only once nothing is owed", async () => {
    await user("usr_gone", "gone@example.com");
    const partnerId = await partnerFor("gone@example.com", "usr_gone");
    await savePayeeDetails(db, SECRET, "usr_gone", { method: "wise", details: "gone@wise.test" });
    const earned = await checkout(partnerId, "gone", "gone-customer@example.org");
    const data = await exportAccountData(db, SECRET, "usr_gone");
    expect(data.account.email).toBe("gone@example.com");
    expect(data.commissions).toHaveLength(1);
    expect(data.payoutMethod?.details).toBe("gone@wise.test");

    await expect(deleteAccount(db, null, "usr_gone", now)).rejects.toMatchObject({
      code: "balance_remaining",
    });
    await db
      .update(commissionEntries)
      .set({ state: "void", voidReason: "test" })
      .where(eq(commissionEntries.id, String(earned.entryId)));
    await deleteAccount(db, null, "usr_gone", now);
    expect(await db.$count(users, eq(users.id, "usr_gone"))).toBe(0);
    expect(await getPayeeDetails(db, SECRET, "usr_gone")).toBeNull();
    const [row] = await db.select().from(partners).where(eq(partners.id, partnerId));
    expect(row).toMatchObject({ userId: null, name: "Deleted partner", status: "rejected" });
    expect(row?.email).not.toContain("gone@example.com");
    await expect(deleteAccount(db, null, "usr_owner", now)).rejects.toMatchObject({
      code: "staff_account",
    });
  });

  it("invites people by email and skips current members", async () => {
    expect(
      parseInviteLines(
        "Ada Example, ada@example.com\ngrace@example.com\nnot an email\nGrace <grace@example.com>",
      ),
    ).toEqual({
      valid: [
        { name: "Ada Example", email: "ada@example.com" },
        { name: null, email: "grace@example.com" },
      ],
      invalid: ["not an email"],
    });
    queued.length = 0;
    await partnerFor("welcome@example.com", null);
    const result = await invitePartners(db, jobs, {
      programId,
      text: "new@example.com\nwelcome@example.com\nbad",
      actorUserId: "usr_owner",
    });
    expect(result).toMatchObject({ invited: 1, alreadyMembers: 1, invalid: ["bad"] });
    const job = queued[0]?.data;
    expect(job).toMatchObject({ type: "partner_invited", email: "new@example.com" });
    expect(await sendNotification(mail(), job)).toBe(1);
    expect(sent.at(-1)).toMatchObject({ subject: "Acme invited you to its partner program" });
    expect(sent.at(-1)?.text).toContain("/join/acme-pro");
  });

  it("compares only customers who came through a link with visits", async () => {
    const partnerId = await partnerFor("rate@example.com", null);
    const [code] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    for (const _ of [1, 2]) {
      await recordClick(db, {
        code: {
          code: code?.code ?? "",
          partnerId,
          programId,
          partnerName: "Rate",
          destinationUrl: baseProgram.destinationUrl,
          attributionWindowDays: 90,
          attributionModel: "last_click",
          appLinks: true,
        },
        source: "snippet",
        landingUrl: "https://www.saas.example.com/pricing",
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
      });
    }
    // One customer through the link, two from a code or added by hand: they never visited.
    await db.insert(referrals).values([
      { id: "ref_rate_link", partnerId, customerKey: "cus_rate_link", source: "click" },
      { id: "ref_rate_code", partnerId, customerKey: "cus_rate_code", source: "promotion_code" },
      { id: "ref_rate_manual", partnerId, customerKey: "cus_rate_manual", source: "manual" },
    ]);
    const report = await analyticsReport(db, {
      days: 7,
      now: new Date(Date.now() + 1000),
      partnerIds: [partnerId],
    });
    expect(report.totals).toMatchObject({ visits: 2, customers: 3, linkCustomers: 1 });
    expect(formatConversion(report.totals.linkCustomers, report.totals.visits)).toBe("50.0%");
    // The partner's overview counts the same way, so the two pages agree.
    const overview = await portalOverview(db, partnerId, new Date(Date.now() + 1000));
    expect(overview).toMatchObject({ visits: 2, referrals30: 3, linkReferrals30: 1 });
    expect(formatConversion(3, 2)).toBe("100.0%");
    expect(formatConversion(1, 0)).toBe("—");
  });

  it("tracks channels and proves the install without recording a click", async () => {
    expect(channelFromUrl("https://x.example.com/?via=a&br_ch=YouTube")).toBe("youtube");
    expect(channelFromUrl("https://x.example.com/?br_ch=no%20spaces")).toBeNull();
    const partnerId = await partnerFor("channel@example.com", null);
    const [code] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    await recordClick(db, {
      code: {
        code: code?.code ?? "",
        partnerId,
        programId,
        partnerName: "Channel",
        destinationUrl: baseProgram.destinationUrl,
        attributionWindowDays: 90,
        attributionModel: "last_click",
        appLinks: true,
      },
      source: "snippet",
      landingUrl: "https://www.saas.example.com/pricing?via=x&br_ch=newsletter",
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    });
    const report = await analyticsReport(db, {
      days: 7,
      now: new Date(Date.now() + 1000),
      partnerIds: [partnerId],
    });
    expect(report.channels).toEqual([{ channel: "newsletter", clicks: 1, visits: 1 }]);

    expect(installCheckCode(SECRET)).toMatch(/^brcheck[0-9a-f]{24}$/);
    await db.update(settings).set({ installVerifiedAt: null });
    const clicksBefore = await db.$count(clicks);
    await recordInstallCheck(db, "https://www.saas.example.com", now);
    const [config] = await db.select().from(settings);
    expect(config?.installVerifiedOrigin).toBe("https://www.saas.example.com");
    expect(await db.$count(clicks)).toBe(clicksBefore);
    expect((await getAdminOnboardingStatus(db)).installDone).toBe(true);
  });
});
