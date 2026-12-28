import {
  ImportSourceError,
  type ImportSource,
  type ImportSourceErrorCode,
} from "@betterrewards/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { partnerOverrides, partners, referralCodes, referrals } from "~/server/db/schema/index";
import { previewImport, runImport, type ImportInput } from "~/server/services/import";
import { IMPORT_SOURCE_MAX_ROWS, readImportSource } from "~/server/services/import-sources";
import { missingLegacyParams } from "~/server/services/link-settings";
import { NOW } from "../helpers/clock";
import { createProgramForTest, seedUser } from "../helpers/factories";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";

// A platform's API end to end, from its answers to the rows in the database: the platform's
// package reads (faked at fetch), and the same import as for a file writes.

const affiliates = [
  {
    id: "aff_ada",
    name: "Ada Example",
    email: "Ada@example.com",
    tracking_id: "ADA123",
    partnership_status: "APPROVED",
    group_id: "grp_vip",
    promoCodes: [{ code: "ADA25" }],
    commissionOverrides: [],
  },
  {
    id: "aff_grace",
    name: "Grace Example",
    email: "grace@example.com",
    tracking_id: "grace",
    partnership_status: "APPROVED",
    group_id: null,
    commissionOverrides: [{ amount: 30, is_percentage: true, apply_to: "all_plans" }],
  },
  {
    id: "aff_lin",
    name: "Lin Example",
    email: "lin@example.com",
    tracking_id: "lin",
    partnership_status: "APPROVED",
    group_id: null,
    commissionOverrides: [{ amount: 15, is_percentage: false, apply_to: "all_plans" }],
  },
  {
    id: "aff_new",
    name: "New Example",
    email: "new@example.com",
    tracking_id: "new",
    partnership_status: "PENDING",
    group_id: null,
  },
];
const referral = (n: number, affiliate: string, overrides = {}) => ({
  id: `ref_${n}`,
  affiliate_id: affiliate,
  customer_id: `cus_${n}`,
  status: "active",
  converted_at: "2024-01-20T15:30:00Z",
  ...overrides,
});

const affonsoWith =
  (customers: object[]): typeof fetch =>
  async (input) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    const answers: Record<string, object> = {
      "/v1/affiliates": { data: affiliates, pagination: { hasNextPage: false } },
      "/v1/program/groups": { data: [{ id: "grp_vip", name: "VIP", is_default: false }] },
      "/v1/program/tracking": {
        data: { default_referral_parameter: "ref", enabled_referral_parameters: ["ref", "via"] },
      },
      "/v1/referrals": { data: customers, has_more: false },
    };
    return Response.json({ success: true, ...answers[pathname] });
  };

const page = (data: object[]) => ({ data, pagination: { next_page: null } });
const rewardfulAnswers: Record<string, object> = {
  "/v1/affiliates": page([
    {
      id: "a1",
      first_name: "Ada",
      last_name: "Example",
      email: "ada@example.com",
      state: "active",
      campaign: { id: "c1" },
      links: [{ url: "https://example.com/?via=ada", token: "ada" }],
    },
  ]),
  "/v1/campaigns": page([{ id: "c1", name: "VIP", default: false }]),
  "/v1/affiliate_coupons": page([{ id: "p1", affiliate_id: "a1", token: "ADA25" }]),
  "/v1/referrals": page([
    {
      id: "r1",
      customer: { id: "cus_1" },
      stripe_customer_id: "cus_1",
      affiliate: { email: "ada@example.com" },
      became_conversion_at: "2024-01-20T15:30:00.000Z",
    },
  ]),
};

const cursorPage = (data: object[]) => ({ data, has_more: false, next_cursor: null });
const toltPartner = { status: "active", program_id: "prg_1", last_name: "Example" };
const toltAnswers: Record<string, object> = {
  "/v2/partners": cursorPage([
    {
      ...toltPartner,
      id: "part_1",
      first_name: "Ada",
      email: "ada@example.com",
      group_id: "grp_vip",
    },
    { ...toltPartner, id: "part_2", first_name: "Lin", email: "lin@example.com" },
  ]),
  "/v2/links": cursorPage([{ id: "lnk_1", value: "ada", param: "via", partner_id: "part_1" }]),
  "/v2/promotion-codes": cursorPage([
    { id: "promo_1", code: "ADA25", active: true, partner_id: "part_1" },
  ]),
  "/v2/groups": cursorPage([{ id: "grp_vip", name: "VIP", is_default: false }]),
  "/v2/flows": cursorPage([
    { id: "flw_1", active: true, partner_overrides: [{ partner_id: "part_2", value: 40 }] },
  ]),
  "/v2/customers": cursorPage([
    {
      id: "cus_ToltsOwnId",
      customer_id: "cus_1",
      status: "active",
      partner_id: "part_1",
      active_at: "2024-01-20T15:30:00.000Z",
    },
  ]),
};

describe("importing from a platform", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let programId: string;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });
  beforeEach(async () => {
    await resetTestDatabase(db);
    await seedUser(db);
    programId = await createProgramForTest(db, {});
  });
  afterAll(async () => {
    await drop();
  });

  async function inputFor(
    customers: object[],
    platform = "affonso",
    fetch = affonsoWith(customers),
  ): Promise<ImportInput> {
    const read = await readImportSource(platform, { apiKey: "sk_live_test", fetch });
    return {
      programId,
      partners: read.partners,
      customers: { table: read.customers, provider: "stripe" },
      connectedProviders: ["stripe"],
      maxRows: IMPORT_SOURCE_MAX_ROWS,
      now: NOW,
    };
  }
  const deps = {
    jobs: null,
    promotions: null,
    actorUserId: "usr_owner",
    newGroups: [{ name: "VIP", rate: null, duration: null, holdDays: null }],
  };

  it("brings partners over with their links and terms, and their customers with them", async () => {
    const input = await inputFor([
      referral(1, "aff_ada"),
      referral(2, "aff_grace", { status: "trialing" }),
      referral(3, "aff_lin"),
      referral(4, "aff_new"),
      referral(5, "aff_ada", { customer_id: null, status: "lead" }),
    ]);

    const preview = await previewImport(db, input);
    expect(preview.missingGroups).toEqual([{ name: "VIP", partners: 1 }]);
    expect(preview.partners?.errors).toMatchObject([
      { code: "invalid_commission", label: "Lin Example", detail: "15 fixed" },
    ]);

    const result = await runImport(db, deps, input);
    expect(result.discountCodes.map(({ code }) => code)).toEqual(["ADA25"]);
    const saved = await db
      .select({ email: partners.email, id: partners.id, code: referralCodes.code })
      .from(partners)
      .innerJoin(referralCodes, eq(referralCodes.partnerId, partners.id))
      .orderBy(partners.email);
    expect(saved.map(({ email, code }) => [email, code])).toEqual([
      ["ada@example.com", "ada123"],
      ["grace@example.com", "grace"],
    ]);
    const [ada, grace] = saved;
    expect(await db.select().from(partnerOverrides)).toMatchObject([
      { partnerId: grace?.id, rateBps: 3000 },
    ]);
    const owned = await db
      .select({
        key: referrals.customerKey,
        partnerId: referrals.partnerId,
        since: referrals.earnedSince,
      })
      .from(referrals)
      .orderBy(referrals.customerKey);
    expect(owned).toEqual([
      { key: "cus_1", partnerId: ada?.id, since: new Date("2024-01-20T15:30:00Z") },
      { key: "cus_2", partnerId: grace?.id, since: null },
    ]);
    // Lin's customer waits for Lin; the one of a partner never approved has nobody to go to.
    expect(result.customers?.errors.map(({ code, label }) => [code, label])).toEqual([
      ["partner_skipped", "cus_3"],
      ["partner_not_found", "cus_4"],
    ]);

    // Running it again, as after the switch, changes nothing.
    const again = await runImport(db, deps, input);
    expect(again.partners?.counts).toMatchObject({ created: 0, codesAdded: 0, unchanged: 2 });
    expect(again.customers?.counts).toMatchObject({ created: 0, unchanged: 2 });
  });

  it.each([
    ["rewardful", rewardfulAnswers, []],
    ["tolt", toltAnswers, [["invalid_commission", "Lin Example", "override in Tolt"]]],
  ])("does the same for %s", async (platform, answers, problems) => {
    const input = await inputFor([], platform, async (request) => {
      const { pathname } = new URL(request instanceof Request ? request.url : request);
      return Response.json(answers[pathname], { status: answers[pathname] ? 200 : 404 });
    });
    const preview = await previewImport(db, input);
    expect(preview.missingGroups).toEqual([{ name: "VIP", partners: 1 }]);

    const result = await runImport(db, deps, input);
    expect(result.partners?.errors.map(({ code, label, detail }) => [code, label, detail])).toEqual(
      problems,
    );
    expect(result.customers?.errors).toEqual([]);
    expect(result.discountCodes.map(({ code }) => code)).toEqual(["ADA25"]);
    expect(
      await db
        .select({
          email: partners.email,
          code: referralCodes.code,
          customer: referrals.customerKey,
        })
        .from(partners)
        .innerJoin(referralCodes, eq(referralCodes.partnerId, partners.id))
        .innerJoin(referrals, eq(referrals.partnerId, partners.id)),
    ).toEqual([{ email: "ada@example.com", code: "ada", customer: "cus_1" }]);
  });

  it("takes as many customers as a platform may have, and no more", async () => {
    const all = Array.from({ length: IMPORT_SOURCE_MAX_ROWS }, (_, i) => referral(i, "aff_ada"));
    const result = await runImport(db, deps, await inputFor(all));
    expect(result.customers?.counts).toMatchObject({ created: IMPORT_SOURCE_MAX_ROWS, errors: 0 });
    expect(await db.$count(referrals)).toBe(IMPORT_SOURCE_MAX_ROWS);

    const tooMany = await inputFor([...all, referral(IMPORT_SOURCE_MAX_ROWS, "aff_ada")]);
    await expect(previewImport(db, tooMany)).rejects.toMatchObject({ code: "too_many_rows" });
  });
});

const failing = (error: Error): ImportSource => ({
  id: "old",
  name: "Old",
  apiKey: { url: "https://old.example.com", permissions: [] },
  read: async () => {
    throw error;
  },
});

const read = (id: string, error: Error) =>
  readImportSource(id, { apiKey: "key", fetch: globalThis.fetch }, [failing(error)]);

describe("reading a platform", () => {
  it("tells the owner why it could not be read", async () => {
    const code: ImportSourceErrorCode = "missing_permission";
    await expect(
      read("old", new ImportSourceError(code, "The key may not read partners")),
    ).rejects.toMatchObject({
      name: "ServiceError",
      code: "import_missing_permission",
      message: "The key may not read partners",
    });
  });

  it("does not dress up a bug as the platform's fault, or accept a platform it does not know", async () => {
    await expect(read("old", new TypeError("bug"))).rejects.toBeInstanceOf(TypeError);
    await expect(read("other", new Error("unused"))).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("link parameters of the old tool", () => {
  it("offers those that work here and are not accepted yet", () => {
    expect(missingLegacyParams(["ref"], ["ref", "via", "Aff", "utm_source", "aff", "a b"])).toEqual(
      ["aff"],
    );
    expect(missingLegacyParams(["a1", "b1", "c1", "d1"], ["e1", "f1"])).toEqual(["e1"]);
  });
});
