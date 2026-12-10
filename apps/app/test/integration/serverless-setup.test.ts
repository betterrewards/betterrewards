import { readMigrationFiles } from "drizzle-orm/migrator";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAuth } from "~/server/auth/auth";
import { closeDatabase, createDatabase, type Database, runMigrations } from "~/server/db/index";
import { users } from "~/server/db/schema/index";
import { applyMigrations, installQueues, MIGRATIONS } from "~/server/db/setup";
import { parseEnv, withPlatformDefaults } from "~/server/env";
import { QUEUES } from "~/server/queue";
import { claimOwnerFromEnv, createOwner } from "~/server/services/owner";
import { createTestDatabase, MIGRATIONS_FOLDER } from "../helpers/test-db";

const baseEnv = {
  APP_URL: "http://localhost:3000",
  DATABASE_URL: "postgres://unused",
  AUTH_SECRET: "x".repeat(32),
  SMTP_HOST: "smtp.example.com",
  EMAIL_FROM: "rewards@example.com",
};

describe("one-click deploy settings", () => {
  it("defaults APP_URL to the Vercel production domain", () => {
    const vercel = { VERCEL: "1", VERCEL_PROJECT_PRODUCTION_URL: "my-rewards.vercel.app" };
    expect(withPlatformDefaults(vercel).APP_URL).toBe("https://my-rewards.vercel.app");
    expect(
      withPlatformDefaults({ ...vercel, APP_URL: "https://rewards.example.com" }).APP_URL,
    ).toBe("https://rewards.example.com");
    expect(withPlatformDefaults({ VERCEL_PROJECT_PRODUCTION_URL: "x.vercel.app" }).APP_URL).toBe(
      undefined,
    );
  });

  it("reads OWNER_EMAIL in lower case and rejects what is not an address", () => {
    expect(parseEnv({ ...baseEnv, OWNER_EMAIL: " You@Example.com " }).OWNER_EMAIL).toBe(
      "you@example.com",
    );
    expect(parseEnv({ ...baseEnv, OWNER_EMAIL: "" }).OWNER_EMAIL).toBeUndefined();
    expect(() => parseEnv({ ...baseEnv, OWNER_EMAIL: "you" })).toThrow("OWNER_EMAIL");
  });

  it("sends with Resend when only its key is given", () => {
    const { SMTP_HOST: _smtp, ...noSmtp } = baseEnv;
    expect(parseEnv({ ...noSmtp, RESEND_API_KEY: "re_x" }).EMAIL_TRANSPORT).toBe("resend");
    expect(parseEnv({ ...baseEnv, RESEND_API_KEY: "re_x" }).EMAIL_TRANSPORT).toBe("smtp");
    expect(parseEnv(baseEnv).EMAIL_TRANSPORT).toBe("smtp");
  });

  it("bundles every migration, hashed the way drizzle's migrator does", () => {
    const fromDisk = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });
    expect(MIGRATIONS.map((m) => [m.hash, m.createdAt])).toEqual(
      fromDisk.map((m) => [m.hash, m.folderMillis]),
    );
  });
});

describe("database setup on serverless deployments", () => {
  let db: Database;
  let url: string;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, url, drop } = await createTestDatabase({ migrate: false }));
    await applyMigrations(db);
  });
  afterAll(async () => {
    await drop();
  });

  // Ownership claims depend on nobody being owner yet: start each test ownerless.
  beforeEach(async () => {
    await db.delete(users);
  });

  it("migrates a new database once, even from instances starting together", async () => {
    // Its own fresh database, so the concurrent-apply assertion does not
    // depend on whether the shared database was already migrated.
    const fresh = await createTestDatabase({ migrate: false });
    const second = createDatabase(fresh.url, { max: 2 });
    try {
      const applied = await Promise.all([applyMigrations(fresh.db), applyMigrations(second)]);
      expect(applied.toSorted((a, b) => a - b)).toEqual([0, MIGRATIONS.length]);
    } finally {
      await closeDatabase(second);
      await fresh.drop();
    }
    expect(await applyMigrations(db)).toBe(0);
    // The Docker migrate command sees nothing left to do.
    await runMigrations(db, MIGRATIONS_FOLDER);
    const { rows } = await db.execute(
      sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
    );
    expect(rows[0]).toEqual({ n: MIGRATIONS.length });
  });

  it("installs the job queues, also when two instances do it at once", async () => {
    await Promise.all([installQueues(url), installQueues(url)]);
    const { rows } = await db.execute(sql`select name from pgboss.queue order by name`);
    expect(rows.map((row) => row.name)).toEqual(
      Object.values(QUEUES).toSorted((a, b) => a.localeCompare(b)),
    );
  });

  it("makes OWNER_EMAIL the owner on their first sign-in, only while there is none", async () => {
    const [partner] = await db
      .insert(users)
      .values({ id: "usr_partner1", email: "partner@example.com" })
      .returning();
    const [owner] = await db
      .insert(users)
      .values({ id: "usr_owner1", email: "owner@example.com" })
      .returning();
    expect(await claimOwnerFromEnv(db, partner!.id, "owner@example.com")).toBe(false);
    expect(await claimOwnerFromEnv(db, owner!.id, "Owner@Example.com")).toBe(true);
    expect(await claimOwnerFromEnv(db, owner!.id, "owner@example.com")).toBe(false);

    // Once there is an owner, the setting no longer hands out ownership.
    await createOwner(db, "someone@example.com", { replace: true });
    expect(await claimOwnerFromEnv(db, owner!.id, "owner@example.com")).toBe(false);
    const roles = await db.select({ email: users.email, role: users.role }).from(users);
    expect(roles.find((u) => u.email === "owner@example.com")?.role).toBe("admin");
    expect(roles.find((u) => u.email === "partner@example.com")?.role).toBe("partner");
  });

  it("claims ownership through a real magic-link sign-in", async () => {
    // A fresh instance: nobody is the owner.
    await db.update(users).set({ role: "partner" });
    const sent: string[] = [];
    const auth = createAuth({
      db,
      env: parseEnv({ ...baseEnv, OWNER_EMAIL: "first@example.com" }),
      mailer: { send: async (message) => void sent.push(message.text) },
    });
    await auth.api.signInMagicLink({
      body: { email: "first@example.com", callbackURL: "/" },
      headers: new Headers(),
    });
    const token = /token=([^&\s]+)/.exec(sent[0] ?? "")?.[1];
    expect(token).toBeTruthy();
    await auth.api.magicLinkVerify({ query: { token: token! }, headers: new Headers() });
    const [user] = await db.select().from(users).where(eq(users.email, "first@example.com"));
    expect(user?.role).toBe("owner");
  });
});
