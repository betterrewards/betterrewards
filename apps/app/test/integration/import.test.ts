import { importErrorsToCsv } from "@betterrewards/core";
import { eq } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { recordEarning } from "~/server/billing/ledger";
import type { PromotionCodeIssuer } from "~/server/billing/promotion-codes";
import { runPromotionCodeJob } from "~/server/jobs/index";
import type { Database } from "~/server/db/index";
import {
  auditEvents,
  partnerGroups,
  partnerOverrides,
  partners,
  promotionCodes,
  referralCodes,
  referrals,
  users,
  webhookDeliveries,
  webhookEndpoints,
} from "~/server/db/schema/index";
import type { JobDeps } from "~/server/jobs/index";
import { QUEUES, type JobSender } from "~/server/queue";
import type { EmailMessage } from "~/server/email/mailer";
import { previewImport, runImport, type ImportDeps } from "~/server/services/import";
import { CUSTOMER_KEY_PROVIDERS } from "~/server/services/import-plan";
import { readCustomersCsv, readPartnersCsv } from "~/server/services/import-rows";
import { linkDiscountCodes } from "~/server/services/discount-links";
import { createPartnerGroup } from "~/server/services/partner-groups";
import { sendNotification } from "~/server/services/notifications";
import { loadPartnerTerms } from "~/server/services/terms";
import { ledgerOf } from "../helpers/ledger";
import { NOW } from "../helpers/clock";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";

// Importing partners and customers (plan phase 3): batched writes, idempotent reruns, the
// earned_since duration anchor, and the promotion-code queue job against a fake issuer.

const ACTOR = "usr_owner";

const PARTNER_HEADERS = "name,email,codes,external id,group,commission %";
const PARTNER_MAPPING = {
  name: "name",
  email: "email",
  codes: "codes",
  externalId: "external id",
  group: "group",
  commission: "commission %",
};
const partnersTable = (csvText: string) => readPartnersCsv({ csvText, mapping: PARTNER_MAPPING });
const CUSTOMER_HEADERS = "customer id,partner email,partner code,first payment date";
const CUSTOMER_MAPPING = {
  customerId: "customer id",
  partnerEmail: "partner email",
  partnerCode: "partner code",
  firstPaymentDate: "first payment date",
};
const customersTable = (csvText: string) =>
  readCustomersCsv({ csvText, mapping: CUSTOMER_MAPPING });

describe("importing partners and customers", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let seq = 0;
  const sentJobs: { name: string; data: object }[] = [];
  const jobs: JobSender = {
    async send(name, data) {
      sentJobs.push({ name, data });
      return "job";
    },
  };
  /** Active discount codes in the fake payment provider, by lower-cased text. */
  const providerCodes = new Map<string, { id: string; code: string; couponId: string | null }>();
  const promoCalls: { couponId: string; code: string }[] = [];
  const fakeIssuer: PromotionCodeIssuer = {
    async createCoupon() {
      return "cpn_test";
    },
    async createPromotionCode(input) {
      promoCalls.push(input);
      return { id: `promo_${promoCalls.length}`, code: input.code };
    },
    async setPromotionCodeActive() {},
    async isPromotionCodeTaken() {
      return false;
    },
    async retrievePromotionCode() {
      return null;
    },
    async findPromotionCodes(codes) {
      return new Map(
        codes.flatMap((code) => {
          const found = providerCodes.get(code.toLowerCase());
          return found ? [[code.toLowerCase(), found] as const] : [];
        }),
      );
    },
    async promotionCodeActive() {
      return true;
    },
  };

  const jobDeps: Omit<JobDeps, "db"> = {
    jobs,
    authSecret: "x".repeat(32),
    fetch: globalThis.fetch,
    now: () => NOW,
    mailer: null,
    appUrl: null,
  };

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });

  beforeEach(async () => {
    await resetTestDatabase(db);
    await seedUser(db);
    sentJobs.length = 0;
    promoCalls.length = 0;
    providerCodes.clear();
  });

  afterAll(async () => {
    await drop?.();
  });

  async function program(overrides: Parameters<typeof createProgramForTest>[1] = {}) {
    const n = ++seq;
    return createProgramForTest(db, {
      name: `Import Program ${n}`,
      destinationUrl: "https://saas.example.com/",
      webProductIds: [],
      ...overrides,
    });
  }

  /** A program whose customers get a discount, so partners get codes from the fake issuer. */
  function discountProgram() {
    return createProgramForTest(
      db,
      {
        name: `Import Discount ${++seq}`,
        destinationUrl: "https://saas.example.com/",
        webProductIds: [],
        discount: { bps: 1000, duration: "once", months: null },
      },
      { promotions: fakeIssuer },
    );
  }

  /** One file's outcome with what the import did, as the tests below look at it. */
  async function importPartnersCsv(
    programId: string,
    csvText: string,
    deps: Partial<ImportDeps> = {},
  ) {
    const result = await runImport(
      db,
      { jobs, promotions: null, actorUserId: ACTOR, ...deps },
      {
        programId,
        partners: partnersTable(csvText),
        customers: null,
        connectedProviders: ["stripe"],
        now: NOW,
      },
    );
    return { ...result, ...result.partners! };
  }

  async function importCustomersCsv(programId: string, csvText: string) {
    const result = await runImport(
      db,
      { jobs, promotions: null, actorUserId: ACTOR },
      {
        programId,
        partners: null,
        customers: { table: customersTable(csvText), provider: "stripe" },
        connectedProviders: ["stripe"],
        now: NOW,
      },
    );
    return { ...result, ...result.customers! };
  }

  async function partnerByEmail(email: string) {
    const [row] = await db.select().from(partners).where(eq(partners.email, email));
    return row;
  }

  async function earn(
    referral: typeof referrals.$inferSelect,
    partnerId: string,
    paymentKey: string,
  ) {
    return db.transaction(async (tx) => {
      const terms = await loadPartnerTerms(tx, partnerId);
      return recordEarning(tx, {
        referral,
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
  }

  it("imports partners approved, linked to their account, with group, commission and codes", async () => {
    const programId = await program();
    const groupId = await createPartnerGroup(
      db,
      { programId, name: "Core Creators", rate: null, duration: null, holdDays: null },
      ACTOR,
    );
    await db.insert(users).values({
      id: "usr_ada_import",
      email: "ada@example.com",
      role: "partner",
    });

    const result = await importPartnersCsv(
      programId,
      [
        PARTNER_HEADERS,
        "Ada Example,ada@example.com,ada|ada-videos,ext-100,core creators,25",
        "Grace Example,grace@example.com,,,,",
      ].join("\n"),
    );
    expect(result.counts).toMatchObject({ created: 2, errors: 0 });

    const ada = await partnerByEmail("ada@example.com");
    expect(ada).toMatchObject({
      status: "approved",
      userId: "usr_ada_import",
      groupId,
      externalId: "ext-100",
    });
    expect(
      (await db.select().from(referralCodes).where(eq(referralCodes.partnerId, ada!.id)))
        .map((row) => row.code)
        .toSorted(),
    ).toEqual(["ada", "ada-videos"]);
    const [override] = await db
      .select()
      .from(partnerOverrides)
      .where(eq(partnerOverrides.partnerId, ada!.id));
    expect(override).toMatchObject({ rateType: "percent", rateBps: 2500 });

    const grace = await partnerByEmail("grace@example.com");
    expect(grace?.status).toBe("approved");
    const graceCodes = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, grace!.id));
    expect(graceCodes).toHaveLength(1);
    expect(graceCodes[0]?.code).toMatch(/^[a-z0-9][a-z0-9_-]{1,62}$/);

    // One audit record with counts only: no emails in it.
    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "partners.imported"));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.data).toMatchObject({ kind: "partners", created: 2, errors: 0 });
    expect(JSON.stringify(audits[0]?.data ?? {})).not.toContain("@example.com");

    // Running the same file again changes nothing.
    const again = await importPartnersCsv(
      programId,
      [
        PARTNER_HEADERS,
        "Ada Example,ada@example.com,ada|ada-videos,ext-100,core creators,25",
        "Grace Example,grace@example.com,,,,",
      ].join("\n"),
    );
    expect(again.counts).toMatchObject({ created: 0, unchanged: 2, errors: 0 });
    expect(await db.$count(partners, eq(partners.programId, programId))).toBe(2);
    expect(await db.$count(referralCodes)).toBe(3);
  });

  it("an existing partner keeps name, group, terms and external id; only missing codes are added", async () => {
    const programId = await program({ rate: { type: "percent", bps: 2000 } });
    const partnersId = await createPartnerForTest(db, programId, {
      name: "Ada Example",
      email: "ada@example.com",
      externalId: "ext-original",
      approve: true,
    });
    const result = await importPartnersCsv(
      programId,
      [PARTNER_HEADERS, "Renamed Ada,ada@example.com,ada|brand-new,ext-other,,99"].join("\n"),
    );
    expect(result.counts).toMatchObject({ created: 0, codesAdded: 1 });

    const [row] = await db.select().from(partners).where(eq(partners.id, partnersId));
    expect(row).toMatchObject({ name: "Ada Example", externalId: "ext-original" });
    const codes = (
      await db.select().from(referralCodes).where(eq(referralCodes.partnerId, partnersId))
    ).map((codeRow) => codeRow.code);
    expect(codes).toContain("brand-new");
    const overrides = await db
      .select()
      .from(partnerOverrides)
      .where(eq(partnerOverrides.partnerId, partnersId));
    expect(overrides).toHaveLength(0);
  });

  it("a code taken by someone else and two rows with one email are row errors, not writes", async () => {
    const programId = await program();
    await createPartnerForTest(db, programId, {
      name: "First",
      email: "first@example.com",
      approve: true,
    });
    const [firstCode] = await db.select().from(referralCodes).limit(1);
    const result = await importPartnersCsv(
      programId,
      [
        PARTNER_HEADERS,
        `Second,second@example.com,${firstCode?.code},, ,`,
        "Third,third@example.com,third-code,,,",
        "Third Again,third@example.com,third-code-2,,,",
      ].join("\n"),
    );
    expect(result.errors.map((error) => [error.line, error.code])).toEqual([
      [2, "code_taken"],
      [4, "duplicate_in_file"],
    ]);
    expect(await partnerByEmail("second@example.com")).toBeUndefined();
    expect(await partnerByEmail("third@example.com")).toBeDefined();
  });

  it("commission 0% is stored as a real override", async () => {
    const programId = await program();
    await importPartnersCsv(
      programId,
      [PARTNER_HEADERS, "Zero Percent,zero@example.com,zero,,,0%"].join("\n"),
    );
    const zero = await partnerByEmail("zero@example.com");
    const [override] = await db
      .select()
      .from(partnerOverrides)
      .where(eq(partnerOverrides.partnerId, zero!.id));
    expect(override).toMatchObject({ rateType: "percent", rateBps: 0 });
  });

  it("imports customer assignments with the first payment date as anchor and created_at", async () => {
    const programId = await program();
    await importPartnersCsv(
      programId,
      [PARTNER_HEADERS, "Ada Example,ada@example.com,ada,,,25"].join("\n"),
    );
    const result = await importCustomersCsv(
      programId,
      [CUSTOMER_HEADERS, "cus_old,ada@example.com,,2024-03-15", "cus_nodate,,ada,"].join("\n"),
    );
    expect(result.counts).toMatchObject({ created: 2, noFirstPaymentDate: 1 });

    const [old] = await db.select().from(referrals).where(eq(referrals.customerKey, "cus_old"));
    expect(old?.source).toBe("manual");
    expect(old?.earnedSince?.toISOString()).toBe("2024-03-15T00:00:00.000Z");
    expect(old?.createdAt.toISOString()).toBe("2024-03-15T00:00:00.000Z");

    const [nodate] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "cus_nodate"));
    expect(nodate?.earnedSince).toBeNull();
    expect(nodate?.createdAt.toISOString()).toBe(NOW.toISOString());

    // Rerunning changes nothing and never moves a customer.
    const again = await importCustomersCsv(
      programId,
      [CUSTOMER_HEADERS, "cus_old,ada@example.com,,2024-03-15"].join("\n"),
    );
    expect(again.counts).toMatchObject({ created: 0, unchanged: 1 });
  });

  it("another partner's customer is reported and never moved", async () => {
    const programId = await program();
    const adaId = await createPartnerForTest(db, programId, {
      name: "Ada",
      email: "ada@example.com",
      approve: true,
    });
    await createPartnerForTest(db, programId, {
      name: "Grace",
      email: "grace@example.com",
      approve: true,
    });
    await db.insert(referrals).values({
      id: "ref_taken_import",
      partnerId: adaId,
      customerKey: "cus_taken",
      source: "click",
    });
    const result = await importCustomersCsv(
      programId,
      [CUSTOMER_HEADERS, "cus_taken,grace@example.com,,2024-01-01"].join("\n"),
    );
    expect(result.errors).toEqual([
      expect.objectContaining({ line: 2, code: "customer_belongs_to_another" }),
    ]);
    const [row] = await db.select().from(referrals).where(eq(referrals.customerKey, "cus_taken"));
    expect(row?.partnerId).toBe(adaId);
  });

  it("a first_payment program does not pay an imported old customer again, but pays a dateless one", async () => {
    const programId = await program({ duration: { kind: "first_payment" } });
    await importPartnersCsv(
      programId,
      [PARTNER_HEADERS, "Ada Example,ada@example.com,ada,,,25"].join("\n"),
    );
    const ada = await partnerByEmail("ada@example.com");
    await importCustomersCsv(
      programId,
      [CUSTOMER_HEADERS, "cus_old,ada@example.com,,2025-01-15", "cus_new,ada@example.com,,"].join(
        "\n",
      ),
    );
    const [old] = await db.select().from(referrals).where(eq(referrals.customerKey, "cus_old"));
    const [fresh] = await db.select().from(referrals).where(eq(referrals.customerKey, "cus_new"));

    const oldEarn = await earn(old!, ada!.id, "pay_import_old_again");
    expect(oldEarn.outcome).toMatchObject({ result: "skipped", reason: "first_payment_only" });
    const newEarn = await earn(fresh!, ada!.id, "pay_import_new_first");
    expect(newEarn.outcome.result).toBe("earned");
    expect(await ledgerOf(db, { partnerId: ada!.id })).toHaveLength(1);
  });

  it("fixed_months 12 measures the window from the imported first payment", async () => {
    const programId = await program({ duration: { kind: "fixed_months", months: 12 } });
    await importPartnersCsv(
      programId,
      [PARTNER_HEADERS, "Ada Example,ada@example.com,ada,,,25"].join("\n"),
    );
    const ada = await partnerByEmail("ada@example.com");
    // NOW is 2026-06-10: 11 months ago still earns, 13 months ago does not.
    await importCustomersCsv(
      programId,
      [
        CUSTOMER_HEADERS,
        "cus_11mo,ada@example.com,,2025-07-10",
        "cus_13mo,ada@example.com,,2025-05-10",
      ].join("\n"),
    );
    const [eleven] = await db.select().from(referrals).where(eq(referrals.customerKey, "cus_11mo"));
    const [thirteen] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "cus_13mo"));
    expect((await earn(eleven!, ada!.id, "pay_11mo")).outcome.result).toBe("earned");
    expect((await earn(thirteen!, ada!.id, "pay_13mo")).outcome).toMatchObject({
      result: "skipped",
      reason: "fixed_duration_elapsed",
    });
  });

  it("an imported customer's first earning here is not a first sale and sends no first-payment email", async () => {
    const programId = await program();
    const [endpoint] = await db
      .insert(webhookEndpoints)
      .values({
        id: `whe_import_${++seq}`,
        url: "https://hooks.example.com/rewards",
        eventTypes: ["commission.created"],
      })
      .returning();
    await importPartnersCsv(
      programId,
      [PARTNER_HEADERS, "Ada Example,ada@example.com,ada,,,25"].join("\n"),
    );
    const ada = await partnerByEmail("ada@example.com");
    await importCustomersCsv(
      programId,
      [CUSTOMER_HEADERS, "cus_old,ada@example.com,,2025-02-01"].join("\n"),
    );
    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, "cus_old"));
    const earned = await earn(referral!, ada!.id, "pay_import_first_here");
    expect(earned.outcome.result).toBe("earned");

    const deliveries = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, endpoint!.id));
    const created = deliveries.filter((row) => row.eventType === "commission.created");
    expect(created).toHaveLength(1);
    expect(created[0]?.payload).toMatchObject({ data: { first_sale: false } });

    const sent: EmailMessage[] = [];
    const mails = await sendNotification(
      {
        db,
        mailer: { send: async (message: EmailMessage) => void sent.push(message) },
        appUrl: "https://app.example.com",
      },
      { type: "commission_earned", entryId: earned.entry!.id },
    );
    expect(mails).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("queues partner.updated deliveries in a batch, one per imported partner", async () => {
    const programId = await program();
    const [endpoint] = await db
      .insert(webhookEndpoints)
      .values({
        id: `whe_import_batch_${++seq}`,
        url: "https://hooks.example.com/rewards",
        eventTypes: ["partner.updated"],
      })
      .returning();
    await importPartnersCsv(
      programId,
      [
        PARTNER_HEADERS,
        "Ada Example,ada@example.com,ada,,,",
        "Grace Example,grace@example.com,grace,,,",
        "Lin Example,lin@example.com,lin,,,",
      ].join("\n"),
    );
    const deliveries = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, endpoint!.id));
    expect(deliveries).toHaveLength(3);
    expect(new Set(deliveries.map((row) => row.eventId)).size).toBe(3);
  });

  it("queues the approval emails in one call, however many partners", async () => {
    const programId = await program();
    const batches: { name: string; keys: (string | undefined)[] }[] = [];
    const bulk: JobSender = {
      send: () => Promise.reject(new Error("one job at a time")),
      async sendMany(name, list) {
        batches.push({ name, keys: list.map((job) => job.singletonKey) });
      },
    };
    const result = await importPartnersCsv(
      programId,
      [PARTNER_HEADERS, "A,a@example.com,,,,", "B,b@example.com,,,,"].join("\n"),
      { jobs: bulk, sendApprovalEmails: true },
    );
    expect(result.createdPartnerIds).toHaveLength(2);
    expect(batches).toEqual([
      {
        name: QUEUES.notification,
        keys: result.createdPartnerIds.map((id) => `approved:${id}`),
      },
    ]);
  });

  it("the promotion-code job creates the code through the issuer; the import only queues it", async () => {
    const programId = await discountProgram();
    const result = await importPartnersCsv(
      programId,
      [PARTNER_HEADERS, "Ada Example,ada@example.com,ada,,,25"].join("\n"),
      { promotions: fakeIssuer },
    );
    // Nothing was created in the provider during the request; one chunked job was queued.
    expect(promoCalls).toHaveLength(0);
    const queued = sentJobs.filter((job) => job.name === QUEUES.promotionCode);
    expect(queued).toHaveLength(1);
    expect(queued[0]?.data).toEqual({ partnerIds: result.createdPartnerIds });

    const deps: JobDeps = { ...jobDeps, db, promotionCodes: fakeIssuer };
    expect(await runPromotionCodeJob(deps, queued[0]?.data)).toEqual({ codes: 1 });
    expect(promoCalls).toEqual([
      {
        couponId: "cpn_test",
        code: "ADA",
        metadata: { betterrewards_partner_id: result.createdPartnerIds[0] },
      },
    ]);
    const codes = await db.select().from(promotionCodes);
    expect(codes).toMatchObject([{ code: "ADA", partnerId: result.createdPartnerIds[0] }]);
  });

  it("one partner's refused promotion code does not keep the others from theirs", async () => {
    const issuer: PromotionCodeIssuer = {
      ...fakeIssuer,
      async createPromotionCode(input) {
        if (input.code === "ADA") throw new Error("code exists");
        return fakeIssuer.createPromotionCode(input);
      },
    };
    const programId = await discountProgram();
    const { createdPartnerIds: partnerIds } = await importPartnersCsv(
      programId,
      [PARTNER_HEADERS, "Ada,ada@example.com,ada,,,", "Grace,grace@example.com,grace,,,"].join(
        "\n",
      ),
    );
    await expect(
      runPromotionCodeJob({ ...jobDeps, db, promotionCodes: issuer }, { partnerIds }),
    ).rejects.toThrow("1 of 2 promotion codes could not be created: Error: code exists");
    expect(await db.select().from(promotionCodes)).toMatchObject([{ code: "GRACE" }]);
  });

  it("imports partners and their customers together, and creates the groups asked for", async () => {
    const programId = await program();
    const input = {
      programId,
      partners: partnersTable(
        [
          PARTNER_HEADERS,
          "Ada Example,ada@example.com,ada,,Core Creators,",
          "Grace Example,grace@example.com,grace,,core creators,10 USD",
          "Bad Row,not-an-email,bad-link,,,",
        ].join("\n"),
      ),
      customers: {
        table: customersTable(
          [
            CUSTOMER_HEADERS,
            "cus_1,ada@example.com,,2024-03-15",
            "cus_2,,GRACE,",
            "cus_3,,bad-link,",
          ].join("\n"),
        ),
        provider: "stripe" as const,
      },
      connectedProviders: ["stripe"],
      now: NOW,
    };
    const preview = await previewImport(db, input);
    expect(preview.partners?.counts).toMatchObject({ created: 2, errors: 1 });
    expect(preview.customers?.counts).toMatchObject({ created: 2, errors: 1 });
    expect(preview.missingGroups).toEqual([{ name: "Core Creators", partners: 2 }]);
    expect(await db.$count(partners)).toBe(0);
    expect(await db.$count(partnerGroups)).toBe(0);

    const result = await runImport(
      db,
      {
        jobs,
        promotions: null,
        actorUserId: ACTOR,
        newGroups: [
          {
            name: "core creators",
            rate: { type: "percent", bps: 3000 },
            duration: null,
            holdDays: null,
          },
          // Not named by the file, so not created.
          { name: "Unused", rate: null, duration: null, holdDays: null },
        ],
      },
      input,
    );
    expect(result.partners?.counts).toMatchObject({ created: 2, errors: 1 });
    expect(result.customers?.errors).toMatchObject([
      { line: 4, code: "partner_skipped", detail: "4" },
    ]);

    const groups = await db.select().from(partnerGroups);
    expect(groups).toMatchObject([{ name: "Core Creators", rateType: "percent", rateBps: 3000 }]);
    const ada = await partnerByEmail("ada@example.com");
    const grace = await partnerByEmail("grace@example.com");
    expect([ada?.groupId, grace?.groupId]).toEqual([groups[0]?.id, groups[0]?.id]);
    expect((await loadPartnerTerms(db, grace!.id))?.override?.rate).toEqual({
      type: "flat",
      amount: 1000,
      currency: "usd",
    });
    const placed = await db.select().from(referrals);
    expect(
      Object.fromEntries(placed.map(({ customerKey, partnerId }) => [customerKey, partnerId])),
    ).toEqual({ cus_1: ada?.id, cus_2: grace?.id });
    const audits = await db.select().from(auditEvents);
    expect(audits.map(({ type }) => type)).toEqual(
      expect.arrayContaining(["partner_group.created", "partners.imported", "customers.imported"]),
    );
  });

  it("a group nobody gave terms for fails its rows instead of being created", async () => {
    const programId = await program();
    const result = await importPartnersCsv(
      programId,
      [PARTNER_HEADERS, "Ada,ada@example.com,,,VIPs,", "Grace,grace@example.com,,,,"].join("\n"),
    );
    expect(result.errors).toMatchObject([{ line: 2, code: "unknown_group", detail: "VIPs" }]);
    expect(result.counts.created).toBe(1);
    expect(await db.$count(partnerGroups)).toBe(0);
  });

  it("links the discount codes partners bring, and a rerun asks only for the missing ones", async () => {
    const programId = await discountProgram();
    providerCodes.set("ada10", { id: "promo_ada", code: "ADA10", couponId: "cpn_old" });
    providerCodes.set("fixed", { id: "promo_fixed", code: "FIXED", couponId: null });
    const headers = `${PARTNER_HEADERS},discount_codes`;
    const partnersFile = readPartnersCsv({
      csvText: [
        headers,
        "Ada,ada@example.com,ada,,,,ada10",
        "Grace,grace@example.com,grace,,,,GONE20|FIXED",
        "Lin,lin@example.com,lin,,,,",
      ].join("\n"),
      mapping: { ...PARTNER_MAPPING, discountCodes: "discount_codes" },
    });
    const run = () =>
      runImport(
        db,
        { jobs, promotions: fakeIssuer, actorUserId: ACTOR },
        {
          programId,
          partners: partnersFile,
          customers: null,
          connectedProviders: [],
          now: NOW,
        },
      );
    const result = await run();
    const ada = await partnerByEmail("ada@example.com");
    const grace = await partnerByEmail("grace@example.com");
    const lin = await partnerByEmail("lin@example.com");
    expect(result.discountCodes).toEqual([
      { partnerId: ada?.id, code: "ada10" },
      { partnerId: grace?.id, code: "GONE20" },
      { partnerId: grace?.id, code: "FIXED" },
    ]);
    // Only the partner who brought no code gets one made.
    expect(sentJobs.filter(({ name }) => name === QUEUES.promotionCode)).toMatchObject([
      { data: { partnerIds: [lin?.id] } },
    ]);

    const link = (links: { partnerId: string; code: string }[]) =>
      linkDiscountCodes(db, fakeIssuer, { programId, links, actorUserId: ACTOR });
    expect((await link(result.discountCodes)).map(({ status }) => status)).toEqual([
      "linked",
      "not_found",
      "unsupported",
    ]);
    expect(await db.select().from(promotionCodes)).toMatchObject([
      {
        partnerId: ada?.id,
        programId,
        code: "ADA10",
        externalId: "promo_ada",
        couponId: "cpn_old",
        origin: "mapped",
      },
    ]);
    expect(promoCalls).toEqual([]);

    // Asking again changes nothing, and nobody else can take the code.
    expect((await link([{ partnerId: ada!.id, code: "ADA10" }]))[0]?.status).toBe("linked");
    expect((await link([{ partnerId: grace!.id, code: "Ada10" }]))[0]?.status).toBe("taken");
    expect((await run()).discountCodes.map(({ code }) => code)).toEqual(["GONE20", "FIXED"]);

    const elsewhere = await program();
    await expect(
      linkDiscountCodes(db, fakeIssuer, {
        programId: elsewhere,
        links: [{ partnerId: ada!.id, code: "ADA10" }],
        actorUserId: ACTOR,
      }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses files it cannot read whole", () => {
    expect(() => partnersTable(`${PARTNER_HEADERS}\n${"x".repeat(1_100_000)}`)).toThrow(
      expect.objectContaining({ code: "file_too_large" }),
    );
    // A GBK or Latin-1 file read as UTF-8: refused instead of storing broken names.
    expect(() => partnersTable(`${PARTNER_HEADERS}\n\uFFFD\uFFFD,a@example.com,,,,`)).toThrow(
      expect.objectContaining({ code: "invalid_encoding" }),
    );
    expect(() => partnersTable("name,name\nAda,Ada")).toThrow(
      expect.objectContaining({ code: "duplicate_headers" }),
    );
    const mappings: Record<string, string>[] = [
      { name: "name" },
      { email: "nope" },
      { email: "email", name: "email" },
      { email: "email", customerId: "name" },
    ];
    for (const mapping of mappings) {
      expect(() => readPartnersCsv({ csvText: "name,email\n", mapping })).toThrow(
        expect.objectContaining({ code: "invalid_mapping" }),
      );
    }
  });

  it("refuses too many rows, an unconnected provider and no file at all", async () => {
    const programId = await program();
    const nothing = {
      programId,
      partners: null,
      customers: null,
      connectedProviders: [],
      now: NOW,
    };
    const manyRows = [
      PARTNER_HEADERS,
      ...Array.from({ length: 2001 }, (_, i) => `P${i},p${i}@example.com,,,,`),
    ].join("\n");
    await expect(
      previewImport(db, { ...nothing, partners: partnersTable(manyRows) }),
    ).rejects.toMatchObject({ code: "too_many_rows" });
    await expect(
      previewImport(db, {
        ...nothing,
        customers: {
          table: customersTable([CUSTOMER_HEADERS, "cus_1,a@example.com,,"].join("\n")),
          provider: "stripe",
        },
      }),
    ).rejects.toMatchObject({ code: "provider_not_connected" });
    await expect(previewImport(db, nothing)).rejects.toMatchObject({ code: "empty_import" });
  });

  it("the error file neutralizes a spreadsheet formula from the uploaded row", async () => {
    const programId = await program();
    const result = await importPartnersCsv(
      programId,
      [PARTNER_HEADERS, '=HYPERLINK("http://evil"),not-an-email,,,,'].join("\n"),
    );
    expect(result.errors).toHaveLength(1);
    const csv = importErrorsToCsv(PARTNER_HEADERS.split(","), result.errors);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).not.toContain("\n=HYPERLINK");
    expect(csv.split("\r\n")[0]).toBe("line,error,name,email,codes,external id,group,commission %");
  });

  it("imports a bulk of 2,000 partners with a bounded number of queries", async () => {
    const programId = await program();
    const rows = Array.from({ length: 2000 }, (_, i) =>
      [`Bulk Partner ${i}`, `bulk${i}@example.com`, `bulk-${i}`, `ext-${i}`, "", "10"].join(","),
    );
    const csvText = [PARTNER_HEADERS, ...rows].join("\n");

    // Count at the pg boundary every query this import runs (the pool's own "query" event
    // does not fire for the callback-style queries drizzle issues).
    let queries = 0;
    const descriptor = Object.getOwnPropertyDescriptor(Client.prototype, "query");
    const originalQuery = descriptor?.value;
    Object.defineProperty(Client.prototype, "query", {
      value: function (this: unknown, ...args: unknown[]) {
        queries++;
        return Reflect.apply(originalQuery, this, args);
      },
    });
    try {
      const result = await importPartnersCsv(programId, csvText);
      expect(result.counts).toMatchObject({ created: 2000, errors: 0 });
    } finally {
      if (descriptor) Object.defineProperty(Client.prototype, "query", descriptor);
    }
    // State reads + chunked inserts + deliveries + audit: dozens, never one per row.
    expect(queries).toBeGreaterThan(0);
    expect(queries).toBeLessThan(100);
    expect(await db.$count(partners, eq(partners.programId, programId))).toBe(2000);
    expect(await db.$count(referralCodes)).toBe(2000);
    const groups = await db.select().from(partnerGroups);
    expect(groups).toHaveLength(0);
    // The customer-key table is the one the providers' own functions build.
    expect(CUSTOMER_KEY_PROVIDERS.paddle.makeKey("ctm_1")).toBe("paddle:ctm_1");
  });
});
