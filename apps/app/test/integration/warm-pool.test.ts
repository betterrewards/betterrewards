import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDatabase, createDatabase, type Database, warmPool } from "~/server/db/index";
import { createTestDatabase } from "../helpers/test-db";

describe("warmPool", () => {
  let url: string;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    const created = await createTestDatabase();
    url = created.db.$client.options.connectionString ?? "";
    drop = created.drop;
  });

  afterAll(async () => {
    await drop();
  });

  async function withPool(max: number, fn: (db: Database) => Promise<void>) {
    const db = createDatabase(url, { max });
    try {
      await fn(db);
    } finally {
      await closeDatabase(db);
    }
  }

  it("opens every free connection at once and leaves them idle", async () => {
    await withPool(3, async (db) => {
      warmPool(db);
      expect(db.$client.totalCount).toBe(3);
      await vi.waitFor(() => expect(db.$client.idleCount).toBe(3));
    });
  });

  it("counts the connections already open or opening, never going past the maximum", async () => {
    await withPool(3, async (db) => {
      const first = db.execute(sql`select pg_sleep(0.05)`);
      warmPool(db);
      expect(db.$client.totalCount).toBe(3);
      await first;
      await vi.waitFor(() => expect(db.$client.idleCount).toBe(3));
      warmPool(db);
      expect(db.$client.totalCount).toBe(3);
      await expect(db.execute(sql`select 1 as one`)).resolves.toBeDefined();
    });
  });

  it("leaves a failed connect to the query that needs the connection", async () => {
    const unreachable = new URL(url);
    unreachable.port = "1";
    const db = createDatabase(unreachable.toString(), { max: 2 });
    try {
      warmPool(db);
      await expect(db.execute(sql`select 1`)).rejects.toThrow("Failed query: select 1");
    } finally {
      await closeDatabase(db);
    }
  });
});
