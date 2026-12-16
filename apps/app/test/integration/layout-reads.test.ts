import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth, issueSessionCookie } from "~/server/auth/auth";
import type { Database } from "~/server/db/index";
import {
  commissionEntries,
  partners,
  payeeDetails,
  referrals,
  settings,
} from "~/server/db/schema/index";
import { type Env, parseEnv } from "~/server/env";
import { providerConfigStore } from "~/server/provider-config";
import { withRequestCache } from "~/server/request-cache";
import { adminMenu } from "~/server/services/admin-home";
import { networkStatus } from "~/server/services/network";
import { getAdminOnboardingStatus, isBillingReady } from "~/server/services/onboarding";
import { countReadyPayouts, payoutPreview } from "~/server/services/payouts";
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

// What every admin page's layout reads, made cheap: the payouts waiting in the menu, each billing
// provider's stored settings, and the language the viewer uses.

describe("the layout's reads", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let env: Env;
  let programId = "";
  let sequence = 0;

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
  });

  afterAll(async () => {
    await drop();
  });

  async function entry(
    partnerId: string,
    amount: number,
    currency: string,
    options: { state?: "approved" | "pending"; reverses?: string } = {},
  ) {
    sequence += 1;
    const id = `layout_${sequence}`;
    await db.insert(referrals).values({
      id: `ref_${id}`,
      partnerId,
      customerKey: `cus_${id}`,
      source: "manual",
    });
    await db.insert(commissionEntries).values({
      id: `ce_${id}`,
      partnerId,
      referralId: `ref_${id}`,
      programId,
      kind: options.reverses ? "reversal" : "earning",
      amount,
      currency,
      state: "pending",
      availableAt: new Date(),
      paymentKey: options.reverses ? null : `pi_${id}`,
      reversesEntryId: options.reverses ?? null,
    });
    // The ledger takes new entries as pending only.
    if ((options.state ?? "approved") === "approved") {
      await db
        .update(commissionEntries)
        .set({ state: "approved", approvedAt: new Date() })
        .where(eq(commissionEntries.id, `ce_${id}`));
    }
    return `ce_${id}`;
  }

  /** A partner the owner can pay: a payout method on their account, or an external id. */
  async function partner(name: string, payBy: "method" | "external-id" | null) {
    const id = await createPartnerForTest(db, programId, { name });
    if (payBy === "method") {
      const userId = await seedUser(db, {
        id: `usr_${name}`,
        email: `${name}@example.com`,
        role: "partner",
      });
      await db.update(partners).set({ userId }).where(eq(partners.id, id));
      await db
        .insert(payeeDetails)
        .values({ userId, method: "paypal", detailsEncrypted: "sealed" });
    }
    if (payBy === "external-id") {
      await db
        .update(partners)
        .set({ externalId: `ext_${name}` })
        .where(eq(partners.id, id));
    }
    return id;
  }

  it("counts the payouts the preview has ready, without reading every entry", async () => {
    await db.update(settings).set({ payoutMinimums: { eur: 100 } });
    const paid = await partner("paid", "method");
    const external = await partner("external", "external-id");
    const unpaid = await partner("unpaid", null);
    // One balance per partner and currency: 1100 usd.
    await entry(paid, 500, "usd");
    await entry(paid, 600, "usd");
    // Below the euro minimum, then over it on another partner.
    await entry(paid, 50, "eur");
    await entry(external, 150, "eur");
    // Netted to nothing.
    const refunded = await entry(external, 300, "usd");
    await entry(external, -300, "usd", { reverses: refunded });
    // Not approved yet.
    await entry(external, 900, "gbp", { state: "pending" });
    // No way to pay them.
    await entry(unpaid, 1_000, "usd");

    const preview = await payoutPreview(db);
    expect(preview.ready.map((row) => [row.name, row.currency, row.amount])).toEqual(
      expect.arrayContaining([
        ["paid", "usd", 1_100],
        ["external", "eur", 150],
      ]),
    );
    expect(preview.ready).toHaveLength(2);
    expect(await countReadyPayouts(db)).toBe(2);
  });

  it("reads every billing provider's settings at once, and sees a write made meanwhile", async () => {
    const appStore = providerConfigStore("billing", "app_store");
    const revenueCat = providerConfigStore("billing", "revenuecat");
    // Tests run shuffled; the readiness test below leaves RevenueCat connected.
    await revenueCat.remove(db, "usr_owner");
    const statements: string[] = [];
    const pool = db.$client;
    const query = pool.query.bind(pool);
    const recording = (...args: Parameters<typeof pool.query>) => {
      const [config] = args as unknown as [string | { text: string }];
      const text = typeof config === "string" ? config : config.text;
      if (text.includes("billing_provider_configs")) statements.push(text);
      return query(...args);
    };
    pool.query = recording as typeof pool.query;
    try {
      const [before, after] = await withRequestCache(async () => {
        const read = await Promise.all([
          appStore.readState(db),
          revenueCat.readState(db),
          appStore.read(db, env),
        ]);
        await revenueCat.write(db, env, {
          enabled: true,
          mode: "live",
          config: { projectId: "proj_1" },
          secrets: {},
          actorUserId: "usr_owner",
          audit: {},
        });
        return [read, await revenueCat.readState(db)] as const;
      });
      expect(before).toEqual([null, null, null]);
      expect(after).toMatchObject({ enabled: true, mode: "live", config: { projectId: "proj_1" } });
      // One read, the write, one read after it.
      expect(statements.filter((text) => text.startsWith("select"))).toHaveLength(2);
    } finally {
      pool.query = query;
    }
  });

  it("knows from the session the viewer's language and onboarding", async () => {
    const completedAt = new Date("2026-05-01T08:00:00.000Z");
    const userId = await seedUser(db, {
      id: "usr_reader",
      email: "reader@example.com",
      role: "partner",
      locale: "zh",
      onboardingCompletedAt: completedAt,
    });
    const auth = createAuth({ db, env, mailer: { send: async () => undefined } });
    const [cookie = ""] = (await issueSessionCookie(auth, userId)).split(";");
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
    expect(session?.user).toMatchObject({
      id: userId,
      locale: "zh",
      onboardingCompletedAt: completedAt,
    });
  });

  it("reads the network connection once in a page load", async () => {
    const statements: string[] = [];
    const pool = db.$client;
    const query = pool.query.bind(pool);
    const recording = (...args: Parameters<typeof pool.query>) => {
      const [config] = args as unknown as [string | { text: string }];
      const text = typeof config === "string" ? config : config.text;
      if (text.includes("network_connection")) statements.push(text);
      return query(...args);
    };
    pool.query = recording as typeof pool.query;
    try {
      // The admin menu, then the network page.
      await withRequestCache(() => Promise.all([adminMenu(db, env), networkStatus(db, env)]));
    } finally {
      pool.query = query;
    }
    expect(statements).toHaveLength(1);
  });

  it("tells the portal whether billing is ready as the onboarding status does", async () => {
    const revenueCat = providerConfigStore("billing", "revenuecat");
    await revenueCat.remove(db, "usr_owner");
    expect(await isBillingReady(db)).toBe(false);
    expect((await getAdminOnboardingStatus(db)).billingDone).toBe(false);
    await revenueCat.write(db, env, {
      enabled: true,
      mode: "live",
      config: { projectId: "proj_2" },
      secrets: {},
      actorUserId: "usr_owner",
      audit: {},
    });
    expect(await isBillingReady(db)).toBe(true);
    expect((await getAdminOnboardingStatus(db)).billingDone).toBe(true);
  });
});
