import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { commissionEntries, referrals, settings } from "~/server/db/schema/index";
import { type Env, parseEnv } from "~/server/env";
import { withRequestCache } from "~/server/request-cache";
import { adminHome, adminMenu } from "~/server/services/admin-home";
import { analyticsReport } from "~/server/services/analytics";
import { getBranding } from "~/server/services/branding";
import { getAdminOnboardingStatus } from "~/server/services/onboarding";
import { clickAt } from "../helpers/clicks";
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-06-30T10:00:00.000Z");
// 30 whole UTC days, today's included, and the 30 before them.
const since = new Date("2026-06-01T00:00:00.000Z");
const previousSince = new Date("2026-05-02T00:00:00.000Z");

/** The statements that ran before, with the same parameters. */
const repeated = (statements: string[]) =>
  statements.filter((statement, index) => statements.indexOf(statement) !== index);

describe("the admin home page load", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let env: Env;
  let programId = "";
  const partnerIds: string[] = [];
  let sequence = 0;

  async function earning(partnerId: string, at: Date, revenue: number) {
    sequence += 1;
    const id = `home_${sequence}`;
    await db.insert(referrals).values({
      id: `ref_${id}`,
      partnerId,
      customerKey: `cus_${id}`,
      source: "manual",
      createdAt: at,
    });
    await db.insert(commissionEntries).values({
      id: `ce_${id}`,
      partnerId,
      referralId: `ref_${id}`,
      programId,
      kind: "earning",
      amount: 1,
      commissionableRevenue: revenue,
      currency: "usd",
      state: "pending",
      availableAt: at,
      paymentKey: `pi_${id}`,
      createdAt: at,
    });
  }

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    env = parseEnv({
      APP_URL: "http://localhost:3000",
      DATABASE_URL: db.$client.options.connectionString ?? "",
      AUTH_SECRET: "x".repeat(32),
      SMTP_HOST: "smtp.example.com",
      EMAIL_FROM: "Rewards <rewards@example.com>",
    });
    await seedUser(db);
    programId = await createProgramForTest(db);
    for (let i = 0; i < 7; i++) partnerIds.push(await createPartnerForTest(db, programId));
    // Clicks and customers spread so the busiest list has a clear order and a cut at five.
    for (const [index, partnerId] of partnerIds.entries()) {
      for (let click = 0; click <= index; click++) {
        await clickAt(db, { partnerId, at: new Date(NOW.getTime() - DAY) });
      }
    }
    const [first = "", second = ""] = partnerIds;
    // Each period's edges: the previous one is [previousSince, since), the current one starts at
    // `since`.
    await earning(first, new Date(previousSince.getTime() - 1), 1);
    await earning(first, previousSince, 10);
    await earning(first, new Date(since.getTime() - 1), 100);
    await earning(second, since, 100_000);
    await earning(second, new Date(NOW.getTime() - DAY), 1_000_000);
  });

  afterAll(async () => {
    await drop();
  });

  /** The layout's guard, then the root, layout and overview loaders, as one GET request runs them. */
  async function pageLoad() {
    await getAdminOnboardingStatus(db, env);
    return Promise.all([getBranding(db), adminMenu(db), adminHome(db, env, NOW)]);
  }

  /** Every statement with its parameters, as the pool received them. */
  async function statementsOf(run: () => Promise<unknown>) {
    const statements: string[] = [];
    const pool = db.$client;
    const query = pool.query.bind(pool);
    const recording = (...args: Parameters<typeof pool.query>) => {
      const [config, values] = args as unknown as [string | { text: string }, unknown[]?];
      statements.push(JSON.stringify([typeof config === "string" ? config : config.text, values]));
      return query(...args);
    };
    pool.query = recording as typeof pool.query;
    try {
      await run();
    } finally {
      pool.query = query;
    }
    return statements;
  }

  it("reads nothing twice", async () => {
    const statements = await statementsOf(() => withRequestCache(pageLoad));
    expect(repeated(statements)).toEqual([]);
    // Without the request's cache the same page load repeats reads, so the check above can fail.
    expect(repeated(await statementsOf(pageLoad)).length).toBeGreaterThan(0);
  });

  it("lists the busiest partners as the analytics report ranks them", async () => {
    const [, , home] = await withRequestCache(pageLoad);
    const report = await analyticsReport(db, { days: 30, now: NOW });
    const expected = report.byPartner
      .filter((partner) => partner.clicks > 0 || partner.customers > 0)
      .slice(0, 5);
    expect(home.topPartners).toEqual(expected);
    expect(home.topPartners).toHaveLength(5);
  });

  it("says what the product page still lacks", async () => {
    const missing = async () => (await adminHome(db, env, NOW)).productPageMissing;
    expect(await missing()).toEqual({ images: true, tagline: true });
    await db.update(settings).set({ tagline: "Reports that write themselves" });
    expect(await missing()).toEqual({ images: true, tagline: false });
  });

  it("splits revenue into the current and the previous period at their edges", async () => {
    const [, , home] = await withRequestCache(pageLoad);
    expect(home.revenue30.amount).toBe(1_100_000);
    expect(home.revenuePrevious.amount).toBe(110);
    // What the owner reads next to it, under Analytics.
    const report = await analyticsReport(db, { days: 30, now: NOW });
    expect(report.totals.total.revenue.amount).toBe(home.revenue30.amount);
  });
});
