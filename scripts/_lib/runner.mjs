import { Client } from "pg";

/**
 * Shared plumbing for the live-sandbox scripts under scripts/e2e-*: a typed Postgres
 * connection to the compose stack, the check/step log helpers and polling waitFor.
 * Previously each script copied these (and shelled out to `psql` in a container,
 * comparing text output), so a fix had to be made five times.
 *
 * `db(query)` resolves to the first column of each row as typed values (boolean,
 * number, string, Date), one value per line-joined string for multi-column queries
 * via the `*` helpers in queries.mjs. It is async: scripts that used it inside
 * waitFor polling already await it; direct call sites await it too.
 *
 * They stay untyped JS on purpose: the .mjs scripts run them directly, and the .ts
 * lifecycle scripts import the same module through runner.d.mts.
 */
export const check = (cond, message) => {
  if (!cond) throw new Error(`FAILED: ${message}`);
  console.info(`  ok: ${message}`);
};
export const step = (name) => console.info(`\n== ${name}`);
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function firstColumnText(rows) {
  return rows
    .map((row) => {
      const value = Object.values(row)[0];
      if (value === null || value === undefined) return "";
      if (value instanceof Date) return value.toISOString();
      return String(value);
    })
    .join("\n");
}

export function createRunner({
  connectionString = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL,
  pollMs = 5000,
  timeoutMs = 180_000,
} = {}) {
  const client = new Client({ connectionString });
  let ready;
  // Serialize queries: scripts issue many small reads, and a single client keeps
  // ordering identical to the old synchronous psql calls.
  let tail = Promise.resolve();
  const query = (sqlText) => {
    const run = async () => {
      ready ??= client.connect();
      await ready;
      const result = await client.query(sqlText);
      return result.rows;
    };
    const next = tail.then(run, run);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const db = async (sqlText) => firstColumnText(await query(sqlText));
  const dbRows = (sqlText) => query(sqlText);

  async function waitFor(what, fn, timeout = timeoutMs) {
    const start = Date.now();
    for (;;) {
      const value = await fn();
      if (value) return value;
      if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${what}`);
      await sleep(pollMs);
    }
  }

  const close = async () => {
    await tail;
    await client.end().catch(() => {});
  };

  return { db, dbRows, check, step, sleep, waitFor, close };
}
