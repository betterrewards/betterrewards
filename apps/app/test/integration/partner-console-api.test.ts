import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { getPartnerSummary } from "~/server/api/endpoints";
import { type ApiContext, type ApiEndpoint, runApiRequest } from "~/server/api/handler";
import * as api from "~/server/api/partners";
import {
  partnerAnalyticsSchema,
  partnerCommissionsSchema,
  partnerMaterialsSchema,
  partnerPayoutsSchema,
  partnerSummarySchema,
  payeeSchema,
} from "~/server/api/schemas";
import type { ApiScope } from "~/server/api/scopes";
import { createApiToken } from "~/server/api/tokens";
import type { Database } from "~/server/db/index";
import {
  auditEvents,
  commissionEntries,
  partners,
  payeeDetails,
  payoutBatches,
  payouts,
  referrals,
  settings,
  users,
} from "~/server/db/schema/index";
import { parseEnv } from "~/server/env";
import { createMaterial } from "~/server/services/materials";
import { getPayeeDetails } from "~/server/services/payees";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { createTestDatabase } from "../helpers/test-db";

// The Admin API acting for one partner: what a partner console outside this app shows and does.

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const AUTH_SECRET = "x".repeat(32);
const NOW = new Date();
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

/** The response parsed by its schema, which strips unknown keys: nothing may be stripped. */
async function body<T extends z.ZodType>(response: Response, schema: T): Promise<z.output<T>> {
  expect(response.status).toBe(200);
  const raw: unknown = await response.json();
  const parsed = schema.parse(raw);
  expect(parsed).toEqual(raw);
  return parsed;
}

describe("the Admin API for a partner console", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let ctx: ApiContext;
  let token = "";
  let readToken = "";
  let people = 0;
  const queued: { name: string; data: unknown }[] = [];

  const READ: ApiScope = "read:partners";
  const WRITE: ApiScope = "write:partner-accounts";

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    ctx = {
      env: parseEnv({
        APP_URL: "https://rewards.example.com",
        DATABASE_URL: db.$client.options.connectionString ?? "",
        AUTH_SECRET,
        SMTP_HOST: "smtp.example.com",
        EMAIL_FROM: "Rewards <rewards@example.com>",
      }),
      db,
      jobs: { send: async (name, data) => (queued.push({ name, data }), null) },
    };
    await seedUser(db);
    await db.update(settings).set({ payoutDay: 15, payoutMinimums: { usd: 5000 } });
    const scoped = async (scopes: ApiScope[]) =>
      (
        await createApiToken(db, {
          name: scopes.join(" "),
          scopes,
          expiresAt: null,
          actorUserId: "usr_owner",
        })
      ).token;
    token = await scoped([READ, WRITE]);
    readToken = await scoped([READ]);
  });

  afterAll(async () => {
    await drop();
  });

  /** One person approved in two programs, who applied from outside and never signed in here. */
  async function robin() {
    people += 1;
    const email = `robin${people}@example.com`;
    const programId = await createProgramForTest(db, { name: `Creators ${people}` });
    const otherProgramId = await createProgramForTest(db, { name: `Agencies ${people}` });
    const partnerId = await createPartnerForTest(db, programId, { name: "Robin", email });
    await createPartnerForTest(db, otherProgramId, { name: "Robin", email });
    return { email, programId, otherProgramId, partnerId };
  }

  /** Two sales: $20 still on hold and $90 payable. */
  async function withSales() {
    const person = await robin();
    const { partnerId, programId } = person;
    const referralId = `ref_${partnerId}`;
    await db
      .insert(referrals)
      .values({ id: referralId, partnerId, customerKey: `cus_${partnerId}`, source: "click" });
    const sale = { partnerId, programId, referralId, kind: "earning", currency: "usd" } as const;
    await db.insert(commissionEntries).values([
      {
        ...sale,
        id: `ent_hold_${partnerId}`,
        paymentKey: `hold_${partnerId}`,
        state: "pending",
        amount: 2000,
        commissionableRevenue: 10_000,
        availableAt: daysAgo(-5),
        createdAt: daysAgo(2),
      },
      {
        ...sale,
        id: `ent_payable_${partnerId}`,
        paymentKey: `payable_${partnerId}`,
        state: "pending",
        amount: 9000,
        commissionableRevenue: 45_000,
        availableAt: daysAgo(1),
        createdAt: daysAgo(3),
      },
    ]);
    await db
      .update(commissionEntries)
      .set({ state: "approved" })
      .where(eq(commissionEntries.id, `ent_payable_${partnerId}`));
    return person;
  }

  function call(
    partnerId: string,
    scope: ApiScope,
    endpoint: ApiEndpoint,
    init: {
      method?: string;
      query?: string;
      body?: unknown;
      params?: Record<string, string>;
      token?: string;
    } = {},
  ) {
    return runApiRequest({
      ctx,
      request: new Request(`https://rewards.example.com/api/v1/x${init.query ?? ""}`, {
        method: init.method ?? "GET",
        headers: { authorization: `Bearer ${init.token ?? token}` },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
      params: { partnerId, ...init.params },
      scope,
      endpoint,
      clientIp: () => "203.0.113.9",
    });
  }

  it("lists a membership's commissions without customers", async () => {
    const { partnerId } = await withSales();
    const { commissions } = await body(
      await call(partnerId, READ, api.getPartnerCommissions),
      partnerCommissionsSchema,
    );
    expect(commissions).toMatchObject([
      { state: "pending", amount: 2000, revenue: 10_000, source: "click", renewal: true },
      { state: "approved", amount: 9000, revenue: 45_000, source: "click", renewal: false },
    ]);
    expect(JSON.stringify(commissions)).not.toContain("cus_");
    expect((await call("ptr_x", READ, api.getPartnerCommissions)).status).toBe(404);
  });

  it("lists payouts and says when money on hold is paid", async () => {
    const { partnerId } = await withSales();
    await db.insert(payoutBatches).values({ id: "bat_1", status: "open" });
    await db.insert(payouts).values({
      id: "pay_1",
      batchId: "bat_1",
      partnerId,
      currency: "usd",
      amount: 6000,
      status: "pending",
    });
    const result = await body(
      await call(partnerId, READ, api.getPartnerPayouts),
      partnerPayoutsSchema,
    );
    expect(result.payouts).toMatchObject([{ id: "pay_1", amount: 6000, status: "pending" }]);
    expect(result.balances).toEqual([
      { currency: "usd", payable: 3000, in_payout: 6000, on_hold: 2000, paid: 0, minimum: 5000 },
    ]);
    expect(result.next_payout_on).toMatch(/-15$/);
    // 9,000 approved less the 6,000 a payout holds, plus 2,000 on hold: exactly the 5,000 minimum.
    expect(result.upcoming).toMatchObject({
      currency: "usd",
      amount: 2000,
      minimum: 5000,
      below_minimum: false,
    });
  });

  it("reports one membership's traffic and sales", async () => {
    const { partnerId } = await withSales();
    const report = await body(
      await call(partnerId, READ, api.getPartnerAnalytics, { query: "?days=7" }),
      partnerAnalyticsSchema,
    );
    expect(report.days).toBe(7);
    expect(report.daily).toHaveLength(7);
    expect(report.totals).toMatchObject({
      conversions: 2,
      money: [{ currency: "usd", revenue: 55_000, commission: 11_000 }],
    });
    expect(
      (await call(partnerId, READ, api.getPartnerAnalytics, { query: "?days=8" })).status,
    ).toBe(400);
  });

  it("tells the terms in force and the owner's notes in the summary", async () => {
    const { partnerId } = await robin();
    const summary = await body(
      await call(partnerId, READ, getPartnerSummary),
      partnerSummarySchema,
    );
    expect(summary.memberships).toHaveLength(2);
    expect(summary.memberships[0]).toMatchObject({
      program_name: expect.stringMatching(/^Creators/),
      status_reason: null,
      terms: {
        rate: { type: "percent", bps: 2000 },
        duration: { kind: "lifetime" },
        hold_days: 30,
      },
      landing_url: "https://saas.example.com/",
      promo_notes: null,
      discount_bps: null,
    });
    for (const { referral_code, referral_url } of summary.memberships) {
      expect(referral_code && new URL(referral_url ?? "").searchParams.get("via")).toBe(
        referral_code,
      );
    }
  });

  it("offers materials to an earning member of that program only", async () => {
    const { partnerId, programId, otherProgramId } = await robin();
    const text = await createMaterial(
      db,
      { programId, kind: "text", title: "Post", body: "Try Acme" },
      "usr_owner",
    );
    const image = await createMaterial(
      db,
      { programId, kind: "image", title: "Banner", mimeType: "image/png", bytes: PNG },
      "usr_owner",
    );
    const elsewhere = await createMaterial(
      db,
      {
        programId: otherProgramId,
        kind: "image",
        title: "Other",
        mimeType: "image/png",
        bytes: PNG,
      },
      "usr_owner",
    );
    const { materials } = await body(
      await call(partnerId, READ, api.getPartnerMaterials),
      partnerMaterialsSchema,
    );
    expect(materials.map((row) => row.id).toSorted()).toEqual([text.id, image.id].toSorted());

    const bytes = await call(partnerId, READ, api.getPartnerMaterialImage, {
      params: { materialId: image.id },
    });
    expect(bytes.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await bytes.arrayBuffer()).equals(PNG)).toBe(true);
    // Another program's image, and one that is not an image.
    for (const materialId of [elsewhere.id, text.id]) {
      const refused = await call(partnerId, READ, api.getPartnerMaterialImage, {
        params: { materialId },
      });
      expect(refused.status).toBe(404);
    }

    const pending = await createPartnerForTest(db, programId, { approve: false });
    const none = await call(pending, READ, api.getPartnerMaterials);
    expect(await none.json()).toEqual({ materials: [] });
  });

  it("saves a payout method it never gives back in full", async () => {
    const { partnerId, email } = await robin();
    const before = await body(await call(partnerId, WRITE, api.getPartnerPayee), payeeSchema);
    expect(before.payee).toBeNull();
    expect(before.available_methods).toContain("bank_transfer");

    const bank = {
      method: "bank_transfer",
      structured: {
        kind: "bank_transfer",
        currency: "GBP",
        account_holder_name: "Robin Example",
        sort_code: "12-34-56",
        account_number: "12345678",
      },
      tax_id: "GB123",
    };
    const saved = await call(partnerId, WRITE, api.savePartnerPayee, { method: "PUT", body: bank });
    const response = await saved.clone().text();
    expect(response).not.toContain("12345678");
    expect(response).not.toContain("GB123");
    expect((await body(saved, payeeSchema)).payee).toMatchObject({
      method: "bank_transfer",
      summary: "GBP · 123456 / ••••5678 · Robin Example",
    });

    // The account it belongs to exists now and holds every membership of the address.
    const [account] = await db.select().from(users).where(eq(users.email, email));
    expect(account).toMatchObject({ role: "partner", emailVerified: true });
    const rows = await db.select().from(partners).where(eq(partners.email, email));
    expect(rows.map((row) => row.userId)).toEqual([account?.id, account?.id]);
    // Stored whole, encrypted, for the owner to pay.
    const stored = await getPayeeDetails(db, [AUTH_SECRET], account?.id ?? "");
    expect(stored).toMatchObject({ structured: { accountNumber: "12345678" }, taxId: "GB123" });
    const [event] = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.subjectId, account?.id ?? ""));
    expect(event?.data).toMatchObject({ method: "bank_transfer", apiToken: expect.any(String) });

    // The partner hears of it: whoever holds the token may not have asked them.
    const told = { name: "notification", data: { type: "payee_changed", userId: account?.id } };
    expect(queued).toContainEqual(told);
    queued.length = 0;
    await call(partnerId, WRITE, api.savePartnerPayee, { method: "PUT", body: bank });
    expect(queued).not.toContainEqual(told);

    // An address is a payout account too: shown so it can be recognized, not copied.
    const paypal = await call(partnerId, WRITE, api.savePartnerPayee, {
      method: "PUT",
      body: { method: "paypal", details: "robin.money@example.com" },
    });
    expect((await body(paypal, payeeSchema)).payee?.summary).toBe("r••@example.com");

    const wrong = await call(partnerId, WRITE, api.savePartnerPayee, {
      method: "PUT",
      body: { ...bank, structured: { ...bank.structured, sort_code: "1" } },
    });
    expect(wrong.status).toBe(400);
  });

  it("needs the account scope to change anything", async () => {
    const { partnerId } = await robin();
    for (const endpoint of [
      api.getPartnerPayee,
      api.savePartnerPayee,
      api.updatePartner,
      api.leavePartnerProgram,
      api.deletePartnerAccount,
    ]) {
      expect((await call(partnerId, WRITE, endpoint, { token: readToken })).status).toBe(403);
    }
  });

  it("never acts on a staff member's account", async () => {
    const programId = await createProgramForTest(db);
    const partnerId = await createPartnerForTest(db, programId, { email: "team@example.com" });
    await seedUser(db, { id: "usr_team", email: "team@example.com", role: "admin" });
    const refused = await call(partnerId, WRITE, api.savePartnerPayee, {
      method: "PUT",
      body: { method: "paypal", details: "attacker@example.com" },
    });
    expect(refused.status).toBe(409);
    expect(await db.$count(payeeDetails, eq(payeeDetails.userId, "usr_team"))).toBe(0);
  });

  it("renames the account, leaves a program and deletes the account once it is settled", async () => {
    const { partnerId, email } = await withSales();
    const renamed = await call(partnerId, WRITE, api.updatePartner, {
      method: "PATCH",
      body: { name: "Robin Q" },
    });
    expect(renamed.status).toBe(204);
    const names = await db.select().from(partners).where(eq(partners.email, email));
    expect(names.map((row) => row.name)).toEqual(["Robin Q", "Robin Q"]);

    expect((await call(partnerId, WRITE, api.leavePartnerProgram, { method: "POST" })).status).toBe(
      204,
    );
    const [left] = await db.select().from(partners).where(eq(partners.id, partnerId));
    expect(left).toMatchObject({ status: "suspended", leftAt: expect.any(Date) });
    // What was earned before leaving stays in view.
    expect((await call(partnerId, READ, api.getPartnerCommissions)).status).toBe(200);

    const owed = await call(partnerId, WRITE, api.deletePartnerAccount, { method: "DELETE" });
    expect(owed.status).toBe(400);
    expect(await owed.json()).toMatchObject({ error: { code: "balance_remaining" } });
    await db
      .update(commissionEntries)
      .set({ state: "void" })
      .where(eq(commissionEntries.partnerId, partnerId));
    expect(
      (await call(partnerId, WRITE, api.deletePartnerAccount, { method: "DELETE" })).status,
    ).toBe(204);
    expect(await db.$count(users, eq(users.email, email))).toBe(0);
    // A deleted partner has no account to act on any more.
    expect(
      (await call(partnerId, WRITE, api.updatePartner, { body: { name: "X" }, method: "PATCH" }))
        .status,
    ).toBe(404);
  });
});
