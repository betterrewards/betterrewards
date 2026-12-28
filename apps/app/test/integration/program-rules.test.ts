import { CLICK_ENV, clickAt } from "../helpers/clicks";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  auditEvents,
  commissionEntries,
  commissionEntryItems,
  partners,
  programWebProducts,
  programs,
  promotionCodes,
  referralCodes,
  referrals,
  settings,
  billingEvents,
  webProducts,
  users,
} from "~/server/db/schema/index";
import type { EmailMessage } from "~/server/email/mailer";
import { analyticsReport } from "~/server/services/analytics";
import { isCodeAvailable } from "~/server/services/codes";
import {
  adminChecklist,
  listAuditEvents,
  listConversions,
  portalChecklist,
} from "~/server/services/insights";
import { programTerms } from "~/server/services/instance-info";
import { sendNotification } from "~/server/services/notifications";
import { applyToProgram, ensurePromotionCode, setPartnerStatus } from "~/server/services/partners";
import {
  approvedPartnerIds,
  programCodeIssues,
  isProgramDiscoverable,
  queueProgramEndedEmails,
  setProgramArchived,
  sweepPrograms,
} from "~/server/services/program-lifecycle";
import {
  createProgram,
  ensureProgramCoupon,
  programInputSchema,
  updateProgram,
} from "~/server/services/programs";
import type { StripeAccount } from "~/server/billing/providers/stripe/account";
import { processStripeEvent } from "~/server/billing/providers/stripe/process";
import {
  closedProgramForCode,
  findActiveCode,
  promotionCodeForPartner,
} from "~/server/tracking/clicks";
import { programEndedPage } from "~/server/tracking/redirect";
import { createTestDatabase } from "../helpers/test-db";
import {
  createPartnerForTest,
  createProgramForTest,
  programInput,
  seedUser,
} from "../helpers/factories";

const NOW = new Date("2026-06-10T08:00:00.000Z");

const DAY = 24 * 60 * 60 * 1000;

/** A Stripe account that remembers coupons and which promotion codes are on. */
function fakeAccount() {
  const coupons: { appliesToProducts: readonly string[] }[] = [];
  const active = new Map<string, boolean>();
  const takenInStripe = new Set<string>();
  /** A key without Promotion codes access: writes fail, and optionally reads too. */
  const access = { noWrite: false, noRead: false };
  let counter = 0;
  const account: StripeAccount = {
    checkPermissions: async () => {
      throw new Error("not used");
    },
    listWebCatalog: async () => [],
    createCoupon: async (input) => {
      coupons.push({ appliesToProducts: input.appliesToProducts });
      return `coupon_${coupons.length}`;
    },
    createPromotionCode: async (input) => {
      const id = `promo_${++counter}`;
      active.set(id, true);
      return { id, code: input.code };
    },
    setPromotionCodeActive: async (id, value) => {
      if (access.noWrite) throw new Error("permission denied");
      active.set(id, value);
    },
    isPromotionCodeTaken: async (code) => {
      if (access.noRead) throw new Error("permission denied");
      return takenInStripe.has(code.toUpperCase());
    },
    retrievePromotionCode: async () => null,
    findPromotionCodes: async () => new Map(),
    promotionCodeActive: async (id) => {
      if (access.noRead) throw new Error("permission denied");
      return active.get(id) ?? null;
    },
    ensureWebhookEndpoint: async () => ({ status: "no_permission" }),
  };
  return { account, coupons, active, takenInStripe, access };
}

describe("program lifecycle, codes and insights", () => {
  let db: Database;
  let drop: () => Promise<void>;
  const stripe = fakeAccount();
  const now = NOW;
  const input = programInput({
    name: "Program",
    destinationUrl: "https://www.saas.example.com/",
    webProductIds: [],
  });

  async function approvedPartner(programId: string, email: string) {
    const id = await createPartnerForTest(
      db,
      programId,
      { name: email.split("@")[0] ?? email, email },
      { promotions: stripe.account },
    );
    const [code] = await db.select().from(referralCodes).where(eq(referralCodes.partnerId, id));
    return { id, code: code?.code ?? "" };
  }

  /** A checkout from a click, processed the way the worker does it. */
  async function payThroughClick(partnerId: string, code: string, key: string) {
    const clickId = await clickAt(db, { partnerId, code, at: new Date(now.getTime() - 1000) });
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
        env: CLICK_ENV,
        gateway: {
          listCheckoutLineItems: async () => [
            { amount: 8000, taxAmount: 0, productId: "prod_pro" },
            { amount: 2000, taxAmount: 0, productId: "prod_other" },
          ],
        } as never,
      },
      eventId,
    );
  }

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db.insert(users).values([
      { id: "usr_owner", email: "owner@example.com", role: "owner" },
      { id: "usr_kim", email: "kim@example.com", role: "partner" },
    ]);
    await db.insert(webProducts).values([{ id: "prod_pro", name: "Pro plan", active: true }]);
  });
  afterAll(async () => {
    await drop?.();
  });

  it("scopes the coupon to the program's products and locks them afterwards", async () => {
    const id = await createProgramForTest(
      db,
      {
        ...input,
        name: "Scoped",
        discount: { bps: 1000, duration: "once", months: null },
        webProductIds: ["prod_pro"],
      },
      { promotions: stripe.account },
    );
    expect(stripe.coupons.at(-1)?.appliesToProducts).toEqual(["prod_pro"]);
    const update = { ...input, name: "Scoped", webProductIds: ["prod_other"] };
    await expect(updateProgram(db, id, update, "usr_owner")).rejects.toMatchObject({
      code: "products_locked",
    });
    await updateProgram(
      db,
      id,
      { ...update, name: "Scoped 2", webProductIds: ["prod_pro"] },
      "usr_owner",
    );
  });

  it("a discount added after Stripe was connected gets its coupon and partner codes", async () => {
    // The setup wizard's order: the program first, the payment provider after.
    const id = await createProgramForTest(db, { ...input, name: "Early", discount: null });
    const { id: partnerId } = await approvedPartner(id, "early@example.com");
    expect(await ensurePromotionCode(db, stripe.account, partnerId, now)).toBeNull();
    const before = stripe.coupons.length;
    expect(await ensureProgramCoupon(db, stripe.account, id)).toBe(false);

    await updateProgram(
      db,
      id,
      {
        ...input,
        name: "Early",
        discount: { bps: 2000, duration: "repeating", months: 3 },
        webProductIds: ["prod_pro"],
      },
      "usr_owner",
    );
    expect(await ensureProgramCoupon(db, null, id)).toBe(false);
    expect(await ensureProgramCoupon(db, stripe.account, id)).toBe(true);
    expect(stripe.coupons.at(-1)?.appliesToProducts).toEqual(["prod_pro"]);
    expect(await approvedPartnerIds(db, id)).toEqual([partnerId]);
    expect(await ensurePromotionCode(db, stripe.account, partnerId, now)).not.toBeNull();

    // Saving again keeps the one coupon.
    expect(await ensureProgramCoupon(db, stripe.account, id)).toBe(false);
    expect(stripe.coupons).toHaveLength(before + 1);
  });

  it("takes any web provider's product ids from the imported catalog", async () => {
    const paddleProduct = "pro_01hv8y5ehszzq0yv20ttx3166y";
    const polarProduct = "6f1d7a0e-2b7c-4c55-9a8e-6b1f3c2d4e5f";
    await db.insert(webProducts).values([
      { id: paddleProduct, provider: "paddle", name: "Paddle plan", active: true },
      { id: polarProduct, provider: "polar", name: "Polar plan", active: true },
    ]);
    const id = await createProgram(
      db,
      null,
      { ...input, name: "Any provider", webProductIds: [paddleProduct, polarProduct] },
      "usr_owner",
    );
    expect(id).toMatch(/^prg_/);
    const ids = programInputSchema.shape.webProductIds;
    expect(ids.safeParse([paddleProduct, polarProduct, "prod_pro"]).success).toBe(true);
    expect(ids.safeParse(["no spaces"]).success).toBe(false);
  });

  it("pays only on products of the imported catalog", async () => {
    const outside = { ...input, name: "Outside", webProductIds: ["prod_never_imported"] };
    await expect(createProgram(db, null, outside, "usr_owner")).rejects.toMatchObject({
      code: "unknown_web_product",
    });
    const id = await createProgramForTest(db, { ...input, name: "Inside" });
    await expect(updateProgram(db, id, outside, "usr_owner")).rejects.toMatchObject({
      code: "unknown_web_product",
    });
  });

  it("archiving stops links, codes and new customers; existing customers keep earning", async () => {
    const programId = await createProgramForTest(
      db,
      { ...input, name: "Closing", discount: { bps: 1000, duration: "once", months: null } },
      { promotions: stripe.account },
    );
    const partner = await approvedPartner(programId, "closing@example.com");
    const [promo] = await db
      .select()
      .from(promotionCodes)
      .where(eq(promotionCodes.partnerId, partner.id));
    expect(await payThroughClick(partner.id, partner.code, "before")).toMatchObject({
      result: "earned",
    });

    await setProgramArchived(db, stripe.account, programId, true, "usr_owner", now);
    expect(await findActiveCode(db, partner.code, now)).toBeNull();
    expect(await closedProgramForCode(db, partner.code, now)).toBe("Closing");
    expect(stripe.active.get(promo?.externalId ?? "")).toBe(false);
    expect(await promotionCodeForPartner(db, partner.id, now)).toBeNull();
    expect(await payThroughClick(partner.id, partner.code, "after")).toMatchObject({
      result: "unattributed",
      reason: "program_closed",
    });
    await expect(
      applyToProgram(
        db,
        stripe.account,
        {
          userId: "usr_kim",
          email: "kim@example.com",
          program: { id: programId },
          name: "Kim",
          note: null,
        },
        now,
      ),
    ).rejects.toMatchObject({ code: "not_found" });

    await setProgramArchived(db, stripe.account, programId, false, "usr_owner", now);
    expect(await findActiveCode(db, partner.code, now)).not.toBeNull();
    expect(stripe.active.get(promo?.externalId ?? "")).toBe(true);
  });

  it("the sweep closes programs past their end date", async () => {
    // End dates are validated against the wall clock, so this sweep runs on real now.
    const wallNow = new Date();
    const programId = await createProgramForTest(
      db,
      {
        ...input,
        name: "Timed",
        discount: { bps: 1000, duration: "once", months: null },
        endsAt: new Date(wallNow.getTime() + DAY),
      },
      { promotions: stripe.account },
    );
    const partner = await approvedPartner(programId, "timed@example.com");
    const after = new Date(wallNow.getTime() + 2 * DAY);
    const openAt = async (at: Date) =>
      (await programTerms(db, "https://r.example.com", at)).find((row) => row.id === programId)
        ?.open;
    expect(await openAt(wallNow)).toBe(true);
    expect(await openAt(after)).toBe(false);
    // The end date applies at once, before the sweep has run.
    expect(await findActiveCode(db, partner.code, after)).toBeNull();

    const result = await sweepPrograms(db, stripe.account, after);
    expect(result.ended).toBeGreaterThanOrEqual(1);
    const [row] = await db.select().from(programs).where(eq(programs.id, programId));
    expect(row?.status).toBe("archived");
    const [promo] = await db
      .select()
      .from(promotionCodes)
      .where(eq(promotionCodes.partnerId, partner.id));
    expect(promo?.active).toBe(false);
    await expect(
      setProgramArchived(db, stripe.account, programId, false, "usr_owner", after),
    ).rejects.toMatchObject({ code: "program_ended" });
    await expect(
      updateProgram(
        db,
        programId,
        { ...input, name: "Timed", endsAt: new Date(wallNow.getTime() - DAY) },
        "usr_owner",
      ),
    ).rejects.toMatchObject({ code: "invalid_end_date" });
  });

  it("lists programs unless the owner makes one invite-only, which still joins by link", async () => {
    const publicId = await createProgramForTest(db, { ...input, name: "Everyone" });
    const privateId = await createProgramForTest(db, {
      ...input,
      name: "Creators circle",
      listed: false,
    });
    const rows = await db.select().from(programs);
    const byId = (id: string) => rows.find((row) => row.id === id);
    expect(byId(publicId)?.listed).toBe(true);
    expect(byId(privateId)?.listed).toBe(false);
    const wallNow = new Date();
    expect(isProgramDiscoverable(byId(publicId)!, wallNow)).toBe(true);
    expect(isProgramDiscoverable(byId(privateId)!, wallNow)).toBe(false);
    // Closed is never discoverable, listed or not.
    expect(isProgramDiscoverable({ ...byId(publicId)!, status: "archived" }, wallNow)).toBe(false);
    // Readers of the Admin API see the flag and leave the program out of their listings.
    const terms = await programTerms(db, "https://r.example.com", wallNow);
    expect(terms.find((row) => row.id === privateId)).toMatchObject({ open: true, listed: false });

    // Whoever has the join link can still apply.
    await seedUser(db, { id: "usr_invited", email: "invited@example.com", role: "partner" });
    const invited = await applyToProgram(db, stripe.account, {
      userId: "usr_invited",
      email: "invited@example.com",
      program: { slug: byId(privateId)?.slug ?? "" },
      name: "Invited",
      note: null,
    });
    expect(invited.programId).toBe(privateId);

    const { discount: _discount, ...editable } = input;
    await updateProgram(
      db,
      privateId,
      { ...editable, name: "Creators circle", listed: true },
      "usr_owner",
    );
    const [after] = await db.select().from(programs).where(eq(programs.id, privateId));
    expect(after?.listed).toBe(true);
  });

  it("the ended page escapes the program name and is a 410", async () => {
    const response = programEndedPage('<script>"x"</script>');
    expect(response.status).toBe(410);
    const html = await response.text();
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("reserves a chosen code and uses it for the link and the promotion code", async () => {
    await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
    const programId = await createProgramForTest(
      db,
      { ...input, name: "Codes", discount: { bps: 1000, duration: "once", months: null } },
      { promotions: stripe.account },
    );
    const [program] = await db.select().from(programs).where(eq(programs.id, programId));
    const slug = program?.slug ?? "";
    expect(await isCodeAvailable(db, stripe.account, "KimReviews")).toBe(true);
    stripe.takenInStripe.add("STRIPETAKEN");
    expect(await isCodeAvailable(db, stripe.account, "stripetaken")).toBe(false);

    const kim = await applyToProgram(db, stripe.account, {
      userId: "usr_kim",
      email: "kim@example.com",
      program: { slug: slug },
      name: "Kim",
      note: null,
      customCode: "KimReviews",
    });
    expect(kim.status).toBe("pending");
    expect(await isCodeAvailable(db, stripe.account, "kimreviews")).toBe(false);

    await setPartnerStatus(db, stripe.account, kim.id, "approved", "usr_owner");
    const [referral] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, kim.id));
    const [promo] = await db
      .select()
      .from(promotionCodes)
      .where(eq(promotionCodes.partnerId, kim.id));
    expect(referral?.code).toBe("kimreviews");
    expect(promo?.code).toBe("KIMREVIEWS");

    await seedUser(db, { id: "usr_lee", email: "lee@example.com", role: "partner" });
    await expect(
      applyToProgram(db, stripe.account, {
        userId: "usr_lee",
        email: "lee@example.com",
        program: { slug: slug },
        name: "Lee",
        note: null,
        customCode: "KIMREVIEWS",
      }),
    ).rejects.toMatchObject({ code: "code_taken" });

    const lee = await applyToProgram(db, stripe.account, {
      userId: "usr_lee",
      email: "lee@example.com",
      program: { slug: slug },
      name: "Lee",
      note: null,
      customCode: "LeeCode",
    });
    await setPartnerStatus(db, stripe.account, lee.id, "rejected", "usr_owner");
    expect(await isCodeAvailable(db, stripe.account, "LeeCode")).toBe(true);

    const sent: EmailMessage[] = [];
    const count = await sendNotification(
      { db, mailer: { send: async (m) => void sent.push(m) }, appUrl: "https://r.example.com" },
      { type: "partner_rejected", partnerId: lee.id },
    );
    expect(count).toBe(1);
    expect(sent[0]).toMatchObject({ to: "lee@example.com", subject: "Your application to Codes" });
  });

  it("the default program can be archived, and takes the role back when restored", async () => {
    const id = await createProgramForTest(
      db,
      { ...input, name: "Default program", isDefault: true },
      { promotions: stripe.account },
    );
    expect(await setProgramArchived(db, stripe.account, id, true, "usr_owner", now)).toEqual({
      changed: true,
    });
    expect(await db.$count(programs, eq(programs.isDefault, true))).toBe(0);
    expect(await setProgramArchived(db, stripe.account, id, true, "usr_owner", now)).toEqual({
      changed: false,
    });
    await setProgramArchived(db, stripe.account, id, false, "usr_owner", now);
    const [restored] = await db.select().from(programs).where(eq(programs.id, id));
    expect(restored).toMatchObject({ status: "active", isDefault: true });
  });

  it("a closed program takes no new members and tells its partners", async () => {
    const programId = await createProgramForTest(
      db,
      { ...input, name: "No newcomers" },
      { promotions: stripe.account },
    );
    const member = await approvedPartner(programId, "member@example.com");
    const away = await approvedPartner(programId, "away@example.com");
    await setPartnerStatus(db, stripe.account, away.id, "suspended", "usr_owner");
    const waiting = await createPartnerForTest(
      db,
      programId,
      { name: "Waiting", email: "waiting@example.com", approve: false },
      { promotions: stripe.account },
    );
    await setProgramArchived(db, stripe.account, programId, true, "usr_owner", now);

    await expect(
      createPartnerForTest(
        db,
        programId,
        { name: "Late", email: "late@example.com" },
        { promotions: stripe.account },
      ),
    ).rejects.toMatchObject({ code: "program_closed" });
    await expect(
      setPartnerStatus(db, stripe.account, waiting, "approved", "usr_owner"),
    ).rejects.toMatchObject({ code: "program_closed" });

    const sent: EmailMessage[] = [];
    const deps = {
      db,
      mailer: { send: async (m: EmailMessage) => void sent.push(m) },
      appUrl: "https://r.example.com",
    };
    // Reinstating is allowed, but a closed program sends no welcome.
    await setPartnerStatus(db, stripe.account, away.id, "approved", "usr_owner");
    expect(await sendNotification(deps, { type: "partner_approved", partnerId: away.id })).toBe(0);
    await setPartnerStatus(db, stripe.account, away.id, "suspended", "usr_owner");

    const queued: { type: string; partnerId: string }[] = [];
    const jobs = {
      send: async (_name: string, data: object) =>
        void queued.push(data as { type: string; partnerId: string }),
    };
    expect(await queueProgramEndedEmails(db, jobs, programId)).toBe(1);
    expect(queued).toEqual([{ type: "program_ended", partnerId: member.id }]);
    expect(await sendNotification(deps, queued[0])).toBe(1);
    expect(sent[0]).toMatchObject({
      to: "member@example.com",
      subject: "No newcomers has ended",
    });
    // A job that runs after the program was restored sends nothing.
    await setProgramArchived(db, stripe.account, programId, false, "usr_owner", now);
    expect(await sendNotification(deps, queued[0])).toBe(0);
  });

  it("keeps Stripe codes honest with a key that cannot write them", async () => {
    const programId = await createProgramForTest(
      db,
      { ...input, name: "Mapped codes" },
      { promotions: stripe.account },
    );
    const partner = await approvedPartner(programId, "mapped@example.com");
    for (const suffix of ["a", "b"]) {
      stripe.active.set(`promo_mapped_${suffix}`, true);
      await db.insert(promotionCodes).values({
        id: `prc_mapped_${suffix}`,
        partnerId: partner.id,
        programId,
        code: `MAPPED${suffix.toUpperCase()}`,
        externalId: `promo_mapped_${suffix}`,
        couponId: "coupon_owner",
        origin: "mapped",
      });
    }
    const issues = async () => (await programCodeIssues(db, now)).get(programId);
    const dbActive = async () =>
      (await db.select().from(promotionCodes).where(eq(promotionCodes.programId, programId))).map(
        (row) => row.active,
      );

    stripe.access.noWrite = true;
    await setProgramArchived(db, stripe.account, programId, true, "usr_owner", now);
    expect(await dbActive()).toEqual([true, true]);
    expect(await issues()).toMatchObject({ stuckOn: 2, stuckOff: 0 });

    // The owner turns one off by hand in Stripe; the sweep notices.
    stripe.active.set("promo_mapped_a", false);
    await sweepPrograms(db, stripe.account, now);
    expect(await issues()).toMatchObject({ stuckOn: 1 });

    stripe.access.noWrite = false;
    await sweepPrograms(db, stripe.account, now);
    expect(await issues()).toMatchObject({ stuckOn: 0 });
    expect(stripe.active.get("promo_mapped_b")).toBe(false);

    // Restoring turns every code back on, also on a program without its own coupon.
    await setProgramArchived(db, stripe.account, programId, false, "usr_owner", now);
    expect(stripe.active.get("promo_mapped_a")).toBe(true);
    expect(stripe.active.get("promo_mapped_b")).toBe(true);
    expect(await dbActive()).toEqual([true, true]);
    expect(await issues()).toMatchObject({ stuckOn: 0, stuckOff: 0 });
  });

  it("a key without promotion code access does not block a chosen code", async () => {
    stripe.access.noRead = true;
    try {
      expect(await isCodeAvailable(db, stripe.account, "NoAccessCode")).toBe(true);
    } finally {
      stripe.access.noRead = false;
    }
  });

  it("reports analytics, conversions with sold items, audit and checklists", async () => {
    const programId = await createProgramForTest(
      db,
      { ...input, name: "Stats" },
      { promotions: stripe.account },
    );
    const a = await approvedPartner(programId, "stats-a@example.com");
    const b = await approvedPartner(programId, "stats-b@example.com");
    await db.insert(programWebProducts).values({ programId, productId: "prod_pro" });
    expect(await payThroughClick(a.id, a.code, "stats")).toMatchObject({ result: "earned" });
    // Referral rows are stamped by the database clock; align them to the fixed window.
    await db.update(referrals).set({ createdAt: now }).where(eq(referrals.partnerId, a.id));

    const later = new Date(now.getTime() + 1000);
    const report = await analyticsReport(db, { days: 7, now: later, programId });
    expect(report.totals).toMatchObject({ clicks: 1, visits: 1, customers: 1, conversions: 1 });
    expect(report.totals.money).toEqual([{ currency: "usd", revenue: 8000, commission: 1600 }]);
    expect(report.byPartner[0]).toMatchObject({ id: a.id, conversions: 1 });
    expect(report.byPartner.map((row) => row.id)).toContain(b.id);
    expect(report.byProgram).toHaveLength(1);

    const scoped = await analyticsReport(db, { days: 30, now: later, partnerIds: [b.id] });
    expect(scoped.totals).toMatchObject({ clicks: 0, customers: 0, conversions: 0 });
    const none = await analyticsReport(db, { days: 7, now: later, partnerIds: [] });
    expect(none.totals.clicks).toBe(0);

    const conversions = await listConversions(db, { programId });
    expect(conversions).toHaveLength(1);
    expect(conversions[0]).toMatchObject({ partnerId: a.id, commission: 1600, source: "click" });
    expect(conversions[0]?.items).toEqual([
      { name: "Pro plan", amount: 8000, eligible: true },
      { name: "prod_other", amount: 2000, eligible: false },
    ]);
    expect(await db.select().from(commissionEntryItems)).not.toHaveLength(0);

    const audit = await listAuditEvents(db, { type: "program.created" });
    expect(audit.types).toContain("partner.created");
    expect(audit.events.every((event) => event.type === "program.created")).toBe(true);
    expect(audit.events[0]?.actorEmail).toBe("owner@example.com");
    expect(audit.events[0]?.subjectName).toBe("Stats");
    const partnerAudit = await listAuditEvents(db, { type: "partner.created" });
    expect(partnerAudit.events.find((event) => event.subjectId === a.id)?.subjectName).toBeTruthy();
    expect(await db.$count(auditEvents)).toBeGreaterThan(0);

    const steps = await adminChecklist(db);
    expect(Object.fromEntries(steps.map((step) => [step.key, step.done]))).toEqual({
      program: true,
      partner: true,
      commission: true,
    });
    const portal = await portalChecklist(db, {
      partnerIds: [b.id],
      approved: true,
      hasPayee: false,
      programId,
    });
    expect(portal.map((step) => step.done)).toEqual([true, false, false, false]);
    expect(await db.$count(commissionEntries)).toBeGreaterThan(0);
    expect(await db.$count(referrals)).toBeGreaterThan(0);
    expect(await db.$count(partners)).toBeGreaterThan(0);
  });
});
