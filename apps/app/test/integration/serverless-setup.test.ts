import { readMigrationFiles } from "drizzle-orm/migrator";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAuth } from "~/server/auth/auth";
import { closeDatabase, createDatabase, type Database, runMigrations } from "~/server/db/index";
import { users } from "~/server/db/schema/index";
import { applyMigrations as applyPendingMigrations, pendingMigrations } from "~/server/db/migrate";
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

const migrationIndex = (tag: string) => MIGRATIONS.findIndex((m) => m.tag === tag);
const fakeMigration = (tag: string, createdAt: number) => ({
  tag,
  query: tag,
  hash: `h_${tag}`,
  createdAt,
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

  it("applies a migration it skipped before, and knows the ones it ran by hash or time", async () => {
    const fresh = await createTestDatabase({ migrate: false });
    try {
      const before = MIGRATIONS.slice(0, migrationIndex("0041_referred_users"));
      const instanceApi = MIGRATIONS.filter((m) => m.tag === "0043_instance_api");
      // What drizzle's newest-timestamp rule left behind: up to 0040, then 0043 on top.
      await applyPendingMigrations(fresh.db, before);
      await applyPendingMigrations(fresh.db, instanceApi);
      expect(await applyMigrations(fresh.db)).toBe(
        MIGRATIONS.length - before.length - instanceApi.length,
      );
      const { rows } = await fresh.db.execute(sql`select to_regclass('referred_users') as t`);
      expect(rows[0]).toEqual({ t: "referred_users" });

      // Rows written under the journal's old `when` values still count by their hash.
      await fresh.db.execute(
        sql`update drizzle.__drizzle_migrations set created_at = created_at - 1000000000 where hash = ${MIGRATIONS[migrationIndex("0042_web_billing_foundation")]?.hash ?? ""}`,
      );
      expect(await applyMigrations(fresh.db)).toBe(0);
      expect(await runMigrations(fresh.db, MIGRATIONS_FOLDER)).toBe(0);
    } finally {
      await fresh.drop();
    }
  });

  it("decides what is pending by identity, not by time", () => {
    const migrations = [fakeMigration("a", 1), fakeMigration("b", 3), fakeMigration("c", 2)];
    expect(
      pendingMigrations(migrations, [{ hash: "h_b", createdAt: 3 }]).map((x) => x.tag),
    ).toEqual(["a", "c"]);
    // An edited file that already ran keeps its `when`: not run again.
    expect(
      pendingMigrations(migrations, [{ hash: "other", createdAt: 1 }]).map((x) => x.tag),
    ).toEqual(["b", "c"]);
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
