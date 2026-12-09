import { execFileSync } from "node:child_process";

/**
 * Shared plumbing for the live-sandbox scripts under scripts/e2e-*: psql access to the
 * compose stack's Postgres, the check/step log helpers and polling waitFor. Previously
 * each script copied these with its own container name, poll interval and timeout, so a
 * fix had to be made five times (and a table rename five times more).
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

export function createRunner({
  postgresContainer = process.env.POSTGRES_CONTAINER ?? "br-e2e-postgres-1",
  pollMs = 5000,
  timeoutMs = 180_000,
} = {}) {
  const db = (query) =>
    execFileSync(
      "docker",
      [
        "exec",
        postgresContainer,
        "psql",
        "-U",
        "betterrewards",
        "-d",
        "betterrewards",
        "-tAc",
        query,
      ],
      { env: process.env },
    )
      .toString()
      .trim();

  async function waitFor(what, fn, timeout = timeoutMs) {
    const start = Date.now();
    for (;;) {
      const value = await fn();
      if (value) return value;
      if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${what}`);
      await sleep(pollMs);
    }
  }

  return { db, check, step, sleep, waitFor };
}
