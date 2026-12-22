import type { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claimTickWindow } from "~/server/jobs/serverless";
import { type JobHandlers, runTick } from "~/server/jobs/tick";
import { createBoss, ensureQueues, QUEUES, type QueueName, withBoss } from "~/server/queue";
import type { Database, DatabaseTarget } from "~/server/db/index";
import { createTestDatabase } from "../helpers/test-db";

// The Cloudflare cron tick against real pg-boss tables: the same queues the Docker worker uses.

describe("job tick (Cloudflare background work)", () => {
  let target: DatabaseTarget;
  let db: Database;
  let drop: () => Promise<void>;
  let installer: PgBoss;
  const ran: { queue: QueueName; data: unknown }[] = [];

  const handlers = (fail: Partial<Record<QueueName, string>> = {}): JobHandlers => {
    const entries = Object.values(QUEUES).map((queue) => [
      queue,
      async (data: unknown) => {
        ran.push({ queue, data });
        if (fail[queue]) throw new Error(fail[queue]);
        return null;
      },
    ]);
    return Object.fromEntries(entries) as JobHandlers;
  };

  beforeAll(async () => {
    const created = await createTestDatabase({ isolated: true });
    drop = created.drop;
    target = created.target;
    db = created.db;
    // What `migrate` does: install pg-boss and create the queues.
    installer = createBoss(target, { supervise: false });
    await installer.start();
    await ensureQueues(installer);
    await installer.stop({ graceful: false });
  });
  afterAll(async () => {
    await drop();
  });

  it("queues due schedules once per minute and works them off", async () => {
    ran.length = 0;
    const now = new Date("2026-11-26T06:00:00Z");
    const schedules = [
      { queue: QUEUES.payoutSchedule, cron: "0 6 * * *" },
      { queue: QUEUES.approveDue, cron: "*/15 * * * *" },
      { queue: QUEUES.payoutBatch, cron: "" },
      { queue: QUEUES.programSweep, cron: "20 0 * * *" },
    ];
    const first = await withBoss(target, (boss) =>
      runTick(boss, handlers(), { now, schedules, supervise: true, deadline: Date.now() + 10_000 }),
    );
    expect(first.scheduled.toSorted()).toEqual(
      [QUEUES.approveDue, QUEUES.payoutSchedule].toSorted(),
    );
    expect(first.completed).toBe(2);
    // The trigger firing twice for the same minute gets an empty window and queues nothing.
    const again = await withBoss(target, (boss) =>
      runTick(boss, handlers(), { now, since: now, schedules, deadline: Date.now() + 10_000 }),
    );
    expect(again.scheduled).toEqual([]);
    expect(ran.map((job) => job.queue).toSorted()).toEqual(
      [QUEUES.approveDue, QUEUES.payoutSchedule].toSorted(),
    );
  });

  it("works jobs a request queued, payments first, and hands failures to pg-boss retries", async () => {
    ran.length = 0;
    await withBoss(target, async (boss) => {
      await boss.send(QUEUES.notification, { type: "partner_approved", partnerId: "ptr_1" });
      await boss.send(QUEUES.stripeEvent, { eventId: "evt_1" });
      await boss.send(QUEUES.webhookDelivery, {});
    });
    const result = await withBoss(target, (boss) =>
      runTick(boss, handlers({ [QUEUES.webhookDelivery]: "endpoint down" }), {
        now: new Date(),
        queues: [QUEUES.stripeEvent, QUEUES.notification, QUEUES.webhookDelivery],
        deadline: Date.now() + 10_000,
      }),
    );
    expect(ran.map((job) => job.queue)).toEqual([
      QUEUES.stripeEvent,
      QUEUES.notification,
      QUEUES.webhookDelivery,
    ]);
    expect(ran[0]?.data).toEqual({ eventId: "evt_1" });
    expect(result).toMatchObject({ completed: 2, failed: 1 });

    // The failed job waits for its retry (JOB_RETRY backoff) instead of running again at once.
    const [failed] = await withBoss(target, (boss) =>
      boss.findJobs(QUEUES.webhookDelivery, { queued: true }),
    );
    expect(failed?.state).toBe("retry");
  });

  it("stops fetching once the time budget is spent", async () => {
    ran.length = 0;
    await withBoss(target, async (boss) => {
      for (let i = 0; i < 3; i++) await boss.send(QUEUES.notification, { n: i });
    });
    const result = await withBoss(target, (boss) =>
      runTick(boss, handlers(), {
        now: new Date(),
        queues: [QUEUES.notification],
        deadline: 0,
      }),
    );
    expect(result.completed).toBe(0);
    const drained = await withBoss(target, (boss) =>
      runTick(boss, handlers(), {
        now: new Date(),
        queues: [QUEUES.notification],
        batchSize: 2,
        deadline: Date.now() + 10_000,
      }),
    );
    expect(drained.completed).toBe(3);
  });

  it("hands each tick the window since the previous one, so jittered ticks miss nothing", async () => {
    ran.length = 0;
    const tick1 = new Date("2026-11-27T05:52:00Z");
    const tick2 = new Date("2026-11-27T06:09:00Z"); // Vercel Hobby: late, irregular
    expect(await claimTickWindow(db, tick1)).toBeNull(); // the first tick ever
    const since = await claimTickWindow(db, tick2);
    expect(since).toEqual(tick1);
    // A duplicate or late trigger gets an empty window.
    expect(await claimTickWindow(db, tick1)).toEqual(tick1);

    const schedules = [
      { queue: QUEUES.payoutBatch, cron: "0 6 * * *" },
      { queue: QUEUES.programSweep, cron: "20 0 * * *" },
    ];
    const result = await withBoss(target, (boss) =>
      runTick(boss, handlers(), {
        now: tick2,
        since,
        schedules,
        deadline: Date.now() + 10_000,
      }),
    );
    // 06:00 passed between the ticks although neither ran at 06:00.
    expect(result.scheduled).toEqual([QUEUES.payoutBatch]);
  });

  it("queues the every-minute jobs of consecutive minutes even when both ticks run in one clock minute", async () => {
    // Cloudflare fires a little before the minute and the work lands just after it, so the
    // ticks for 06:01 and 06:02 can both send within the same wall-clock minute.
    ran.length = 0;
    const every = [{ queue: QUEUES.webhookDelivery, cron: "* * * * *" }];
    const tick = (since: string, now: string) =>
      withBoss(target, (boss) =>
        runTick(boss, handlers(), {
          now: new Date(now),
          since: new Date(since),
          schedules: every,
          queues: [QUEUES.webhookDelivery],
          deadline: Date.now() + 10_000,
        }),
      );
    const first = await tick("2026-11-28T06:00:57.769Z", "2026-11-28T06:01:57.769Z");
    const second = await tick("2026-11-28T06:01:57.769Z", "2026-11-28T06:02:57.769Z");
    expect(first.scheduled).toEqual([QUEUES.webhookDelivery]);
    expect(second.scheduled).toEqual([QUEUES.webhookDelivery]);
    expect(ran.filter((job) => job.queue === QUEUES.webhookDelivery)).toHaveLength(2);
  });
});
