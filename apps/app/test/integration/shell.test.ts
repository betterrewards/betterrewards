import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SessionUser } from "~/server/auth/auth";
import type { Database } from "~/server/db/index";
import { partners, settings, users } from "~/server/db/schema/index";
import { type Env, parseEnv } from "~/server/env";
import { withRequestCache } from "~/server/request-cache";
import { balances } from "~/server/services/ledger";
import { getPartnerProfile } from "~/server/services/onboarding";
import { getPayeeDetails } from "~/server/services/payees";
import { partnersForUser, portalOverview, programStates } from "~/server/services/queries";
import { adminShell, partnerShell } from "~/server/services/shell";
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

const SECRET = "x".repeat(32);

const owner: SessionUser = {
  id: "usr_owner",
  email: "owner@example.com",
  name: "Owner",
  image: null,
  role: "owner",
};
const admin: SessionUser = {
  id: "usr_admin",
  email: "admin@example.com",
  name: "",
  image: null,
  role: "admin",
};
const newcomer: SessionUser = {
  id: "usr_newcomer",
  email: "newcomer@example.com",
  name: "",
  image: null,
  role: "partner",
};
const member: SessionUser = {
  id: "usr_member",
  email: "member@example.com",
  name: "Member",
  image: null,
  role: "partner",
};

describe("the layouts' shells", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let env: Env;
  let memberPartnerId = "";

  // Tests run shuffled: each one states the member's application and the setup it starts from.
  async function memberApplication(status: "pending" | "approved") {
    await db.update(partners).set({ status }).where(eq(partners.id, memberPartnerId));
  }

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    env = parseEnv({
      APP_URL: "http://localhost:3000",
      DATABASE_URL: db.$client.options.connectionString ?? "",
      AUTH_SECRET: SECRET,
      SMTP_HOST: "smtp.example.com",
      EMAIL_FROM: "Rewards <rewards@example.com>",
    });
    for (const user of [owner, admin, newcomer, member]) {
      await seedUser(db, { id: user.id, email: user.email, name: user.name, role: user.role });
    }
    const programId = await createProgramForTest(db);
    await createProgramForTest(db, { name: "Second" });
    memberPartnerId = await createPartnerForTest(db, programId, {
      name: "Member",
      email: member.email,
      approve: false,
    });
    await db
      .update(partners)
      .set({ userId: member.id, status: "pending" })
      .where(eq(partners.id, memberPartnerId));
    await db
      .update(users)
      .set({ onboardingCompletedAt: new Date() })
      .where(eq(users.id, member.id));
  });

  afterAll(async () => {
    await drop();
  });

  describe("admin", () => {
    it("sends the signed-out to sign in and partners to the portal", async () => {
      expect(await adminShell(db, env, null)).toEqual({ status: "signed-out" });
      expect(await adminShell(db, env, member)).toEqual({ status: "partner" });
    });

    it("sends the owner to the wizard until setup is finished; admins skip it", async () => {
      await memberApplication("pending");
      await db.update(settings).set({ onboardingCompletedAt: null });
      expect(await adminShell(db, env, owner)).toEqual({ status: "onboarding" });
      expect(await adminShell(db, env, admin)).toMatchObject({
        status: "ready",
        viewer: admin,
        menu: { pendingPartners: 1 },
      });
      await db.update(settings).set({ onboardingCompletedAt: new Date() });
      expect(await adminShell(db, env, owner)).toMatchObject({
        status: "ready",
        viewer: owner,
        menu: { pendingPartners: 1, activePartners: 0 },
      });
    });
  });

  describe("portal", () => {
    it("sends the signed-out to sign in and an unfinished application to the wizard", async () => {
      expect(await partnerShell(db, SECRET, null)).toEqual({ status: "signed-out" });
      expect(await partnerShell(db, SECRET, newcomer)).toEqual({ status: "onboarding" });
    });

    it("shows a partner's pages once a program approves them", async () => {
      await memberApplication("pending");
      expect(await partnerShell(db, SECRET, member)).toMatchObject({
        status: "ready",
        viewer: member,
        approved: false,
        canDiscover: false,
      });
      await memberApplication("approved");
      expect(await partnerShell(db, SECRET, member)).toMatchObject({
        status: "ready",
        approved: true,
        // The second program is open and not joined.
        canDiscover: true,
        counts: { openPrograms: 1 },
      });
    });

    it("lets the owner look at the portal without a wizard", async () => {
      expect(await partnerShell(db, SECRET, owner)).toMatchObject({
        status: "ready",
        viewer: owner,
        approved: true,
        canDiscover: false,
      });
    });
  });

  it("takes the account row from the session instead of reading it again", async () => {
    await memberApplication("approved");
    const [row] = await db.select().from(users).where(eq(users.id, member.id));
    const account = {
      name: row?.name ?? "",
      onboardingCompletedAt: row?.onboardingCompletedAt ?? null,
    };
    const read: string[] = [];
    const pool = db.$client;
    const query = pool.query.bind(pool);
    const recording = (...args: Parameters<typeof pool.query>) => {
      const [config] = args as unknown as [string | { text: string }];
      const text = typeof config === "string" ? config : config.text;
      if (text.includes('from "users"')) read.push(text);
      return query(...args);
    };
    pool.query = recording as typeof pool.query;
    let given: unknown;
    try {
      given = await partnerShell(db, SECRET, member, account);
    } finally {
      pool.query = query;
    }
    expect(read).toEqual([]);
    expect(given).toEqual(await partnerShell(db, SECRET, member));
  });

  it("reads nothing twice in a portal page load", async () => {
    await memberApplication("approved");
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
      // The layout's shell, then what the overview page reads of the same things.
      await withRequestCache(async () => {
        await partnerShell(db, SECRET, member);
        await Promise.all([
          partnersForUser(db, member.id),
          getPayeeDetails(db, [SECRET], member.id),
          getPartnerProfile(db, member.id),
          programStates(db),
          balances(db, memberPartnerId),
          portalOverview(db, memberPartnerId, new Date()),
        ]);
      });
    } finally {
      pool.query = query;
    }
    expect(statements.filter((text, index) => statements.indexOf(text) !== index)).toEqual([]);
  });
});
