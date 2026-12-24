import { and, eq, gt, lte, or, sql } from "drizzle-orm";
import type { Database, DatabaseTarget } from "../db/index";
import { jobTicks } from "../db/schema/index";
import { QUEUES, queueName } from "../queue";
import type { WakeBinding } from "../runtime";

// Without a long-running worker, a job whose retry is due later waits for the next cron tick,
// hours away. Where the host can run a tick at a given time (the WAKE binding), each run of the
// queues asks for one when the earliest waiting job is due, and that tick asks for the next.

const WAKE_ROW = "wake";

/** Never sooner, so a job that cannot be picked up does not run ticks back to back. */
const MIN_WAIT_MS = 15_000;
/** Never later; the tick then asks again. Hosts' queues hold a message for a limited time. */
const MAX_WAIT_MS = 6 * 60 * 60 * 1000;

/** When the earliest waiting job is due (in the past if it already is); null without any. */
async function nextJobAt(db: Database, target: DatabaseTarget): Promise<Date | null> {
  // Only queues a tick works: a job in any other would be due forever.
  const names = Object.values(QUEUES).map((name) => sql`${queueName(target, name)}`);
  const { rows } = await db.execute<{ at: string | null }>(
    sql`select extract(epoch from min(start_after)) * 1000 as at
        from pgboss.job
        where state in ('created', 'retry') and name in (${sql.join(names, sql`, `)})`,
  );
  const at = rows[0]?.at;
  return at === null || at === undefined ? null : new Date(Math.ceil(Number(at)));
}

/** Remembers the wake; false when an earlier one, still to come, will ask again. */
async function claimWake(db: Database, at: Date, now: Date): Promise<boolean> {
  const claimed = await db
    .insert(jobTicks)
    .values({ id: WAKE_ROW, lastTickAt: at })
    .onConflictDoUpdate({
      target: [jobTicks.tenantId, jobTicks.id],
      set: { lastTickAt: at },
      setWhere: or(gt(jobTicks.lastTickAt, at), lte(jobTicks.lastTickAt, now)),
    })
    .returning({ id: jobTicks.id });
  return claimed.length > 0;
}

/** Asks for a tick when the earliest waiting job is due. Returns when, or null if none is needed. */
export async function wakeForNextJob(
  db: Database,
  target: DatabaseTarget,
  wake: WakeBinding,
  now = new Date(),
): Promise<Date | null> {
  const due = await nextJobAt(db, target);
  if (!due) return null;
  const wait = Math.min(Math.max(due.getTime() - now.getTime(), MIN_WAIT_MS), MAX_WAIT_MS);
  const at = new Date(now.getTime() + wait);
  if (!(await claimWake(db, at, now))) return null;
  try {
    await wake.at(at);
  } catch (error) {
    // Nothing will come: let the next run ask again.
    await db.delete(jobTicks).where(and(eq(jobTicks.id, WAKE_ROW), eq(jobTicks.lastTickAt, at)));
    throw error;
  }
  return at;
}
