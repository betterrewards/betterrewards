import { Pool } from "pg";
import type { ConstructorOptions } from "pg-boss";
import { type DatabaseTarget, normalizeConnectionString } from "./index";
import { tenantClient } from "./tenant-client";

type QueueDatabase = NonNullable<ConstructorOptions["db"]>;

/** pg-boss sends some work as a script of several statements, its own BEGIN and COMMIT included. */
const isScript = (text: string) => /;\s*\S/.test(text);
/** The script without them, for the transaction `runScript` opens. */
const scriptBody = (text: string) =>
  /^\s*BEGIN\s*;([\s\S]*?)COMMIT\s*;?\s*$/i.exec(text)?.[1] ?? text;

/**
 * pg-boss's connection to a shared database. Its tables are under the same row-level security as
 * the app's (grant_app_role() in the migrations), so it must name the tenant too, and it then
 * loads and maintains only the tenant's queues.
 */
export function tenantQueues(
  { DATABASE_URL, TENANT_ID }: DatabaseTarget,
  max: number,
): { db: QueueDatabase; close: () => Promise<void> } {
  const pool = new Pool({
    Client: tenantClient(TENANT_ID),
    connectionString: normalizeConnectionString(DATABASE_URL),
    max,
  });
  let closing = false;
  pool.on("error", (error) => {
    // On Workers, pg's socket reports "closed" once more after the pool has shut down cleanly.
    if (!closing) console.error("[jobs] queue connection lost", error);
  });

  /** A script cannot carry the tenant's name along, so a transaction around it does. */
  const runScript = async (text: string) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(scriptBody(text));
      await client.query("COMMIT");
      client.release();
      return result;
    } catch (error) {
      // Closed, not reused: its transaction may still be open.
      client.release(true);
      throw error;
    }
  };

  return {
    db: {
      executeSql: (text, values) =>
        !values?.length && isScript(text) ? runScript(text) : pool.query(text, values),
    },
    close: () => {
      closing = true;
      return pool.end();
    },
  };
}
