import { sql } from "drizzle-orm";
import type { Database } from "../db/index";

export type JobsHealth = {
  /** Jobs created (or due to start) more than five minutes ago and still not picked up. */
  backlogged: number;
  /** Jobs in the failed state (retry exhausted or terminal failure). */
  failed: number;
};

/**
 * Queue health for the admin overview: notification emails, commission approvals and payout
 * batches all ride the pg-boss queues, so a stopped worker silently stalls them. Returns null
 * when the queue schema is not there yet (fresh database before the first boss start).
 */
export async function getJobsHealth(db: Database): Promise<JobsHealth | null> {
  try {
    const rows = await db.execute<{ backlogged: number; failed: number }>(sql`
      select
        count(*) filter (
          where state = 'created'
            and coalesce(start_after, created_on) < now() - interval '5 minutes'
        )::int as backlogged,
        count(*) filter (where state = 'failed')::int as failed
      from pgboss.job
    `);
    const row = rows.rows[0];
    return { backlogged: row?.backlogged ?? 0, failed: row?.failed ?? 0 };
  } catch {
    return null;
  }
}
