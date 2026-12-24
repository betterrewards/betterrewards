import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeDatabase,
  createDatabase,
  type Database,
  type DatabaseTarget,
  grantAppRole,
} from "~/server/db/index";
import { lockKey } from "~/server/db/lock";
import {
  billingEvents,
  clicks,
  commissionEntries,
  commissionEntryEvents,
  partners,
  programs,
  referrals,
  settings,
  users,
} from "~/server/db/schema/index";
import { ensureDatabaseReady, installQueues, resetDatabaseReady } from "~/server/db/setup";
import { claimTickWindow, type JobHandlers, runTick } from "~/server/jobs/tick";
import { wakeForNextJob } from "~/server/jobs/wake";
import { createBoss, ensureQueues, JOB_RETRY, QUEUES, withBoss } from "~/server/queue";
import { getJobsHealth } from "~/server/services/jobs-health";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { createTestDatabase, tenantTarget, TEST_APP_ROLE } from "../helpers/test-db";

// Two tenants of one shared database, connected the way their instances are.

const rowsOf = async <T extends Record<string, unknown>>(
  db: Database,
  query: ReturnType<typeof sql>,
) => (await db.execute<T>(query)).rows;

/** The Postgres error code behind a failed query. */
async function errorCode(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    const cause = error instanceof Error && error.cause ? error.cause : error;
    return typeof cause === "object" && cause !== null && "code" in cause ? cause.code : cause;
  }
}

const earning = (
  of: { referralId: string; partnerId: string; programId: string },
  paymentKey = "in_1",
) => ({
  ...of,
  id: `ent_${of.referralId}_${paymentKey}`,
  kind: "earning" as const,
  amount: 100,
  currency: "usd",
  availableAt: new Date("2026-07-15T00:00:00Z"),
  paymentKey,
});

/** A program, a partner and an earning, with the same outside ids for every tenant. */
async function fill(db: Database, tenant: string) {
  const actorUserId = await seedUser(db, { id: `usr_${tenant}`, email: "owner@example.com" });
  const programId = await createProgramForTest(db, {}, { actorUserId });
  const partnerId = await createPartnerForTest(
    db,
    programId,
    { email: "partner@example.com" },
    { actorUserId },
  );
  await db.insert(billingEvents).values({
    id: "evt_1",
    eventType: "invoice.paid",
    provider: "stripe",
    environment: "Sandbox",
    providerCreatedAt: new Date("2026-06-10T08:00:00Z"),
  });
  const referralId = `ref_${tenant}`;
  await db
    .insert(referrals)
    .values({ id: referralId, partnerId, customerKey: "cus_1", source: "click" });
  await db.insert(commissionEntries).values(earning({ referralId, partnerId, programId }));
  return { programId, partnerId };
}

const tenantOf = async (db: Pick<Database, "execute">) =>
  (await db.execute<{ id: string }>(sql`select current_setting('app.tenant_id') as id`)).rows;

describe("tenants of a shared database", () => {
  let owner: Database;
  let url: string;
  let drop: () => Promise<void>;
  const targets: Record<"acme" | "globex", DatabaseTarget> = {
    acme: { DATABASE_URL: "", TENANT_ID: "acme" },
    globex: { DATABASE_URL: "", TENANT_ID: "globex" },
  };
  let acme: Database;
  let globex: Database;

  beforeAll(async () => {
    ({ db: owner, url, drop } = await createTestDatabase({ isolated: true }));
    // What the host's deploy does: the queues' schema, then the app's grants on everything.
    await installQueues(url);
    await grantAppRole(owner, TEST_APP_ROLE);
    targets.acme = tenantTarget(url, "acme");
    targets.globex = tenantTarget(url, "globex");
    acme = createDatabase(targets.acme, { max: 3 });
    globex = createDatabase(targets.globex, { max: 3 });
  });
  afterAll(async () => {
    await closeDatabase(acme);
    await closeDatabase(globex);
    await drop();
  });

  beforeEach(async () => {
    resetDatabaseReady();
    for (const id of ["acme", "globex"]) {
      await owner.execute(sql`select delete_tenant(${id})`);
      await owner.execute(sql`select create_tenant(${id})`);
    }
  });

  it("covers every table: tenant, policy, and an index to read a tenant's rows by", async () => {
    const tables = await rowsOf<{
      name: string;
      tenant: boolean;
      secured: boolean;
      policies: number;
      indexed: boolean;
    }>(
      owner,
      sql`select c.relname as name, c.relrowsecurity as secured,
            a.attnum is not null as tenant,
            (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies,
            exists (
              select 1 from pg_index i where i.indrelid = c.oid and i.indkey[0] = a.attnum and i.indpred is null
            ) as indexed
          from pg_class c
          left join pg_attribute a on a.attrelid = c.oid and a.attname = 'tenant_id'
          where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
            and c.relname not in ('tenants', 'exchange_rates')`,
    );
    expect(tables.length).toBeGreaterThan(40);
    expect(tables.filter((t) => !(t.tenant && t.secured && t.policies === 1 && t.indexed))).toEqual(
      [],
    );
  });

  it("has the tenant in every foreign key to a tenant's row", async () => {
    // The tenant pairs with the tenant, and "set null" clears the reference, never the tenant.
    const keys = await rowsOf<{ name: string; paired: boolean; clears: string[] | null }>(
      owner,
      sql`select k.conname as name,
            exists (
              select 1 from unnest(k.conkey, k.confkey) as pair (own, theirs)
              where pair.own = a.attnum and pair.theirs = b.attnum
            ) as paired,
            (select array_agg(c.attname::text) from pg_attribute c
              where c.attrelid = k.conrelid and k.confdeltype = 'n'
                and c.attnum = any (coalesce(k.confdelsetcols, k.conkey))) as clears
          from pg_constraint k
          join pg_attribute a on a.attrelid = k.conrelid and a.attname = 'tenant_id'
          join pg_attribute b on b.attrelid = k.confrelid and b.attname = 'tenant_id'
          where k.contype = 'f' and k.connamespace = 'public'::regnamespace`,
    );
    expect(keys.length).toBeGreaterThan(40);
    expect(keys.filter((key) => !key.paired || key.clears?.includes("tenant_id"))).toEqual([]);
  });

  it("keeps the same outside ids of two tenants apart", async () => {
    const a = await fill(acme, "acme");
    const b = await fill(globex, "globex");
    expect((await acme.select().from(partners)).map((row) => row.id)).toEqual([a.partnerId]);
    expect((await globex.select().from(partners)).map((row) => row.id)).toEqual([b.partnerId]);
    expect(await acme.$count(settings)).toBe(1);

    // Every table, by what the owner sees: neither tenant sees a row of the other.
    const tables = await rowsOf<{ name: string }>(
      owner,
      sql`select table_name as name from information_schema.columns where table_schema = 'public' and column_name = 'tenant_id'`,
    );
    let filled = 0;
    for (const { name } of tables) {
      const counts = sql`select tenant_id, count(*)::int as rows from ${sql.identifier(name)} group by 1`;
      const all = await rowsOf<{ tenant_id: string; rows: number }>(owner, counts);
      if (all.length > 1) filled += 1;
      for (const [db, tenant] of [
        [acme, "acme"],
        [globex, "globex"],
      ] as const) {
        const own = all.filter((row) => row.tenant_id === tenant);
        expect({ name, rows: await rowsOf(db, counts) }).toEqual({ name, rows: own });
      }
    }
    expect(filled).toBeGreaterThan(5);
  });

  it("neither reads, changes nor deletes another tenant's rows", async () => {
    await fill(acme, "acme");
    const { programId, partnerId } = await fill(globex, "globex");
    const theirs = eq(programs.id, programId);
    expect(await acme.select().from(programs).where(theirs)).toEqual([]);
    expect(await acme.update(programs).set({ name: "Mine" }).where(theirs).returning()).toEqual([]);
    expect(await acme.delete(users).where(eq(users.id, "usr_globex")).returning()).toEqual([]);
    expect(await globex.$count(users)).toBe(1);

    // Nor gives it a row, or points one of its own at theirs.
    expect(
      await errorCode(
        acme.insert(users).values({ id: "usr_forged", email: "x@example.com", tenantId: "globex" }),
      ),
    ).toBe("42501");
    expect(await errorCode(acme.update(settings).set({ tenantId: "globex" }))).toBe("42501");
    const [own] = await acme.select().from(partners);
    expect(
      await errorCode(
        acme
          .insert(commissionEntries)
          .values(earning({ referralId: "ref_acme", partnerId: own?.id ?? "", programId }, "in_2")),
      ),
    ).toBe("23503");
    expect(
      await errorCode(
        acme.insert(clicks).values({ id: "clk_1", partnerId, code: "x", source: "snippet" }),
      ),
    ).toBe("23503");
  });

  it("clears a reference to a deleted row and keeps the tenant", async () => {
    const { partnerId } = await fill(acme, "acme");
    await acme.update(partners).set({ userId: "usr_acme" });
    await acme.insert(clicks).values({ id: "clk_1", partnerId, code: "x", source: "snippet" });
    await acme.update(referrals).set({ clickId: "clk_1" });
    await acme.delete(users).where(eq(users.id, "usr_acme"));
    await acme.delete(clicks);
    expect(await acme.select().from(partners)).toMatchObject([{ userId: null, tenantId: "acme" }]);
    expect(await acme.select().from(referrals)).toMatchObject([
      { clickId: null, tenantId: "acme" },
    ]);
  });

  it("may not manage tenants, truncate, or rewrite the ledger", async () => {
    await fill(acme, "acme");
    for (const statement of [
      sql`select create_tenant('mine')`,
      sql`select delete_tenant('globex')`,
      sql`select grant_app_role(current_user)`,
      sql`select adopt_tenant('acme')`,
      sql`insert into tenants (id) values ('mine')`,
      sql`delete from tenants`,
      sql`truncate settings`,
      sql`truncate pgboss.job_common`,
      sql`delete from commission_entries`,
      sql`update pgboss.bam set command = 'drop table settings'`,
    ]) {
      expect(await errorCode(acme.execute(statement))).toBe("42501");
    }
    expect(await rowsOf(acme, sql`select id from tenants`)).toEqual([{ id: "acme" }]);
  });

  it("shows nothing to a connection that names no tenant", async () => {
    await fill(acme, "acme");
    const client = await acme.$client.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.tenant_id', '', true)");
      const { rows } = await client.query("select count(*)::int as rows from users");
      expect(rows).toEqual([{ rows: 0 }]);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("names the tenant for every query, in and out of transactions, and leaves none behind", async () => {
    const seen = await Promise.all(
      Array.from({ length: 60 }, (_, i) => {
        const [db, id] = i % 2 ? ([acme, "acme"] as const) : ([globex, "globex"] as const);
        const read = i % 3 ? tenantOf(db) : db.transaction((tx) => tx.transaction(tenantOf));
        return read.then((rows) => rows.length === 1 && rows[0]?.id === id);
      }),
    );
    expect(seen.every(Boolean)).toBe(true);

    // After an error too, and a transaction that was rolled back.
    expect(await errorCode(acme.execute(sql`select 1 / 0`))).toBe("22012");
    expect(await errorCode(acme.transaction((tx) => tx.execute(sql`select 1 / 0`)))).toBe("22012");
    expect(await tenantOf(acme)).toEqual([{ id: "acme" }]);
    // Values, commands and results come through as from a plain client.
    const result = await acme.$client.query("select $1::int as a, $2::text as b", [1, null]);
    expect(result).toMatchObject({ command: "SELECT", rowCount: 1, rows: [{ a: 1, b: null }] });
  });

  it("takes locks of its own", async () => {
    const lock = sql`select pg_try_advisory_xact_lock(${lockKey("sweep")}) as held`;
    await acme.transaction(async (tx) => {
      await tx.execute(lock);
      expect(await rowsOf(globex, lock)).toEqual([{ held: true }]);
      expect(await rowsOf(acme, lock)).toEqual([{ held: false }]);
    });
  });

  it("deletes a tenant with its ledger and jobs, and leaves the others alone", async () => {
    await fill(acme, "acme");
    await fill(globex, "globex");
    for (const [db, target] of [
      [acme, targets.acme],
      [globex, targets.globex],
    ] as const) {
      await ensureDatabaseReady(db, target);
      await withBoss(target, (boss) => boss.send(QUEUES.notification, { n: 1 }));
    }
    const left = async (tenant: string) => {
      const [row] = await rowsOf<{ entries: number; events: number; jobs: number }>(
        owner,
        sql`select
          (select count(*)::int from ${commissionEntries} where tenant_id = ${tenant}) as entries,
          (select count(*)::int from ${commissionEntryEvents} where tenant_id = ${tenant}) as events,
          (select count(*)::int from pgboss.job where name = ${`${QUEUES.notification}/${tenant}`}) as jobs`,
      );
      return row;
    };
    expect(await left("acme")).toEqual({ entries: 1, events: 1, jobs: 1 });
    expect(await rowsOf(owner, sql`select delete_tenant('acme') as deleted`)).toEqual([
      { deleted: true },
    ]);
    expect(await left("acme")).toEqual({ entries: 0, events: 0, jobs: 0 });
    expect(await left("globex")).toEqual({ entries: 1, events: 1, jobs: 1 });
    expect(await rowsOf(owner, sql`select delete_tenant('acme') as deleted`)).toEqual([
      { deleted: false },
    ]);
    // The ledger still refuses a plain delete, and a self-hosted instance its own end.
    expect(await errorCode(owner.execute(sql`delete from commission_entries`))).toBe("23001");
    expect(await errorCode(owner.execute(sql`select delete_tenant('default')`))).toBe("23001");
  });

  it("works each tenant's jobs from its own queues", async () => {
    await ensureDatabaseReady(acme, targets.acme);
    await ensureDatabaseReady(globex, targets.globex);
    await withBoss(targets.acme, (boss) => boss.send(QUEUES.notification, { of: "acme" }));
    // The sender of a long-running server.
    const sender = await createBoss(targets.globex, { supervise: false }).start();
    await sender.insert(QUEUES.notification, [{ data: { of: "globex" } }]);
    await sender.stop({ graceful: false });

    expect(await rowsOf(acme, sql`select name, data from pgboss.job`)).toEqual([
      { name: "notification/acme", data: { of: "acme" } },
    ]);
    await owner.execute(
      sql`update pgboss.job_common set state = 'failed' where name = 'notification/globex'`,
    );
    expect(await getJobsHealth(acme)).toEqual({ backlogged: 0, failed: 0 });
    expect(await getJobsHealth(globex)).toEqual({ backlogged: 0, failed: 1 });

    const ran: unknown[] = [];
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every queue has one
    const handlers = Object.fromEntries(
      Object.values(QUEUES).map((queue) => [queue, async (data: unknown) => ran.push(data)]),
    ) as JobHandlers;
    const now = new Date("2026-11-26T06:00:00Z");
    const tick = async (db: Database, target: DatabaseTarget) => {
      const since = await claimTickWindow(db, now);
      return withBoss(target, async (boss) => {
        expect((await boss.getQueues()).map((queue) => queue.name).toSorted()).toEqual(
          Object.values(QUEUES).toSorted(),
        );
        const schedules = [{ queue: QUEUES.approveDue, cron: "0 6 * * *" }];
        const options = { now, since, schedules, supervise: true, deadline: Date.now() + 10_000 };
        return runTick(boss, handlers, options);
      });
    };
    expect(await tick(acme, targets.acme)).toEqual({
      scheduled: [QUEUES.approveDue],
      completed: 2,
      failed: 0,
    });
    // Nor does one's waiting job wake the other, and its queues take new retries under the policies.
    await withBoss(targets.acme, async (boss) => {
      await boss.updateQueue(QUEUES.approveDue, { retryLimit: 8 });
      await ensureQueues(boss);
      expect((await boss.getQueues()).every((q) => q.retryLimit === JOB_RETRY.retryLimit)).toBe(
        true,
      );
      await boss.send(QUEUES.approveDue, {}, { startAfter: 600 });
    });
    const woken: string[] = [];
    for (const [db, target] of [
      [acme, targets.acme],
      [globex, targets.globex],
    ] as const) {
      await wakeForNextJob(db, target, { at: async () => void woken.push(target.TENANT_ID) });
    }
    expect(woken).toEqual(["acme"]);
    // One tenant's tick does not count as the other's.
    expect(await tick(globex, targets.globex)).toMatchObject({ scheduled: [QUEUES.approveDue] });
    expect(ran).toEqual([{ of: "acme" }, {}, {}]);
    expect(() => createBoss(targets.acme, { supervise: true })).toThrow(/tick/);
  });

  it("turns one tenant's export into a self-hosted instance", async () => {
    // What pg_dump under the policies leaves in a database of its own: that tenant alone.
    const own = await createTestDatabase({ isolated: true });
    try {
      const exported = createDatabase({ DATABASE_URL: own.url, TENANT_ID: "acme" }, { max: 1 });
      await fill(exported, "acme");
      await closeDatabase(exported);
      const adopt = sql`select adopt_tenant('acme')`;
      expect(await errorCode(own.db.execute(adopt))).toBe("23001"); // `default` is there too.
      await own.db.execute(sql`delete from tenants where id = 'default'`);
      const keys = sql`select conrelid::regclass::text as on_table, conname, pg_get_constraintdef(oid) as definition
        from pg_constraint where contype = 'f' order by 1, 2`;
      const before = await rowsOf(own.db, keys);
      await own.db.execute(adopt);
      expect(await rowsOf(own.db, keys)).toEqual(before);

      expect(await rowsOf(own.db, sql`select id from tenants`)).toEqual([{ id: "default" }]);
      expect(await rowsOf(own.db, sql`select tenant_id, id from commission_entries`)).toEqual([
        { tenant_id: "default", id: "ent_ref_acme_in_1" },
      ]);
      // It runs as one: its queues are made, and the ledger is guarded again.
      await ensureDatabaseReady(own.db, own.target);
      expect(await errorCode(own.db.execute(sql`delete from commission_entries`))).toBe("23001");
    } finally {
      await own.drop();
    }
  });

  describe("before serving a tenant", () => {
    it("refuses a role that sees every tenant", async () => {
      const target = { DATABASE_URL: url, TENANT_ID: "acme" };
      const db = createDatabase(target, { max: 1 });
      await expect(ensureDatabaseReady(db, target)).rejects.toThrow(/bypasses row-level security/);
      await closeDatabase(db);
      expect(await errorCode(owner.execute(sql`select grant_app_role(current_user::text)`))).toBe(
        "42501",
      );
    });

    it("refuses a tenant that does not exist", async () => {
      const target = tenantTarget(url, "initech");
      const db = createDatabase(target, { max: 1 });
      await expect(ensureDatabaseReady(db, target)).rejects.toThrow(/no tenant "initech"/);
      await closeDatabase(db);
    });

    it("refuses a database whose host has not migrated it", async () => {
      const [last] = await rowsOf<{ id: number; hash: string; created_at: string }>(
        owner,
        sql`delete from drizzle.__drizzle_migrations where id = (select max(id) from drizzle.__drizzle_migrations) returning *`,
      );
      await expect(ensureDatabaseReady(acme, targets.acme)).rejects.toThrow(/lacks 1 migration/);
      await owner.execute(
        sql`insert into drizzle.__drizzle_migrations (id, hash, created_at) values (${last?.id}, ${last?.hash}, ${last?.created_at})`,
      );
      await ensureDatabaseReady(acme, targets.acme);
    });

    it("checks the database once for all its tenants, and each tenant and role by itself", async () => {
      const query = vi.spyOn(globex.$client, "query");
      await ensureDatabaseReady(acme, targets.acme);
      await ensureDatabaseReady(globex, targets.globex);
      expect(JSON.stringify(query.mock.calls)).toContain("from tenants");
      expect(JSON.stringify(query.mock.calls)).not.toMatch(/__drizzle_migrations|row_security/);
      query.mockRestore();

      for (const [target, refusal] of [
        [tenantTarget(url, "initech"), /no tenant "initech"/],
        [{ DATABASE_URL: url, TENANT_ID: "acme" }, /bypasses row-level security/],
      ] as const) {
        const db = createDatabase(target, { max: 1 });
        await expect(ensureDatabaseReady(db, target)).rejects.toThrow(refusal);
        await closeDatabase(db);
      }
    });
  });
});
