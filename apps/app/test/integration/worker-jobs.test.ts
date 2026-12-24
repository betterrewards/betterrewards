import {
  createEarning,
  createId,
  verifyWebhookSignature,
  WEBHOOK_MAX_ATTEMPTS,
} from "@betterrewards/core";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  commissionEntries,
  payouts,
  referrals,
  billingEvents,
  sessions,
  webhookDeliveries,
  webhookEndpoints,
} from "~/server/db/schema/index";
import {
  type JobDeps,
  runApproveDueJob,
  runMaintenanceJob,
  runPayoutBatchJob,
  runWebhookDeliveryJob,
} from "~/server/jobs/index";
import { markPayoutPaid } from "~/server/services/payouts";
import { endpointSecret } from "~/server/services/webhooks";
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

const DAY = 24 * 60 * 60 * 1000;
const AUTH_SECRET = "y".repeat(40);

describe("worker jobs", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let clock = new Date("2026-05-01T00:00:00.000Z");
  const sent: { name: string; data: object; startAfter?: Date }[] = [];
  const requests: { url: string; headers: Headers; body: string }[] = [];
  let responseStatus = 500;
  let partnerId = "";
  let referralId = "";
  let programId = "";
  let seedSeq = 0;

  const deps = (): JobDeps => ({
    db,
    promotionCodes: null,
    mailer: null,
    appUrl: null,
    jobs: {
      send: async (name, data, options) => {
        sent.push({ name, data, ...(options?.startAfter && { startAfter: options.startAfter }) });
        return "job";
      },
    },
    authSecret: AUTH_SECRET,
    fetch: (async (url: string, init: RequestInit) => {
      requests.push({
        url,
        headers: new Headers(init.headers),
        body: typeof init.body === "string" ? init.body : "",
      });
      return new Response(null, { status: responseStatus });
    }) as typeof fetch,
    now: () => clock,
  });

  async function addApprovedEarning(paymentKey: string, amount: number) {
    const entry = createEarning({
      partnerId,
      referralId,
      amount,
      currency: "eur",
      paymentKey,
      holdDays: 10,
      now: new Date(clock.getTime() - 20 * DAY),
    });
    await db.insert(commissionEntries).values(entry);
  }

  /** A fresh partner with one approved, batched, pending payout of 2500 (own rows, any order). */
  async function seedPendingPayout() {
    seedSeq += 1;
    const partner = await createPartnerForTest(db, programId, {
      name: `Seed ${seedSeq}`,
      email: `seed${seedSeq}@example.com`,
      externalId: `acct-seed-${seedSeq}`,
    });
    const refId = createId("ref");
    await db.insert(referrals).values({
      id: refId,
      partnerId: partner,
      customerKey: `cus_seed_${seedSeq}`,
      source: "manual",
    });
    const entry = createEarning({
      partnerId: partner,
      referralId: refId,
      amount: 2_500,
      currency: "eur",
      paymentKey: `pi_seed_${seedSeq}`,
      holdDays: 10,
      now: new Date(clock.getTime() - 20 * DAY),
    });
    await db.insert(commissionEntries).values(entry);
    await runApproveDueJob(deps());
    const { batchId } = await runPayoutBatchJob(deps());
    const [payout] = await db
      .select()
      .from(payouts)
      .where(and(eq(payouts.partnerId, partner), eq(payouts.status, "pending")));
    return { batchId, payout, partner };
  }

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    programId = await createProgramForTest(db, {
      name: "Bounty",
      rate: { type: "flat", amount: 2_500, currency: "eur" },
      duration: { kind: "first_payment" },
      holdDays: 10,
      webProductIds: [],
    });
    partnerId = await createPartnerForTest(db, programId, {
      name: "Lin Example",
      email: "lin@example.com",
      externalId: "acct-77",
    });
    referralId = createId("ref");
    await db
      .insert(referrals)
      .values({ id: referralId, partnerId, customerKey: "cus_worker", source: "manual" });
    await db.insert(webhookEndpoints).values({
      id: "whe_test",
      url: "https://hooks.example.com/rewards",
      eventTypes: ["payout.confirmed"],
    });
  });

  afterAll(async () => {
    await drop?.();
  });

  it("approve-due approves entries whose hold period has elapsed", async () => {
    await addApprovedEarning("pi_w1", 2_500);
    expect(await runApproveDueJob(deps())).toEqual({ approved: 1 });
    expect(await runApproveDueJob(deps())).toEqual({ approved: 0 });
  });

  it("marking a payout paid sends a signed payout.confirmed notification, with retries", async () => {
    const deliveriesBefore = await db.$count(webhookDeliveries);
    const requestOffset = requests.length;
    const { payout } = await seedPendingPayout();
    expect(payout).toBeTruthy();
    expect(payout).toMatchObject({ status: "pending", amount: 2_500, currency: "eur" });
    // Nothing is sent before the owner confirms the payment.
    expect(await runWebhookDeliveryJob(deps())).toEqual({ delivered: 0, retried: 0, failed: 0 });

    expect(
      await markPayoutPaid(db, payout?.id ?? "", {
        reference: "sepa-2026-05-001",
        actorUserId: "usr_owner",
        now: clock,
      }),
    ).toBe(true);
    const entries = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.partnerId, payout!.partnerId));
    expect(entries.every((entry) => entry.state === "paid")).toBe(true);

    responseStatus = 500;
    const sentBefore = sent.length;
    expect(await runWebhookDeliveryJob(deps())).toEqual({ delivered: 0, retried: 1, failed: 0 });
    // Not due again until the backoff elapses, and then by a job of its own.
    expect(await runWebhookDeliveryJob(deps())).toEqual({ delivered: 0, retried: 0, failed: 0 });
    const again = sent.slice(sentBefore);
    expect(again.map((job) => job.name)).toEqual(["webhook-delivery"]);
    const wait = (again[0]?.startAfter?.getTime() ?? 0) - clock.getTime();
    expect(wait).toBeGreaterThan(30_000);
    expect(wait).toBeLessThanOrEqual(32_000);

    const request = requests[requestOffset];
    expect(request?.url).toBe("https://hooks.example.com/rewards");
    const body = JSON.parse(request?.body ?? "{}") as {
      type: string;
      id: string;
      data: Record<string, unknown>;
    };
    expect(body).toMatchObject({
      type: "payout.confirmed",
      data: {
        payout_id: payout?.id,
        partner_external_id: payout?.partnerId ? `acct-seed-${seedSeq}` : "acct-77",
        currency: "eur",
        amount: 2_500,
        reference: "sepa-2026-05-001",
      },
    });
    expect(request?.headers.get("idempotency-key")).toBe(body.id);
    await expect(
      verifyWebhookSignature({
        secret: endpointSecret(AUTH_SECRET, "whe_test"),
        body: request?.body ?? "",
        header: request?.headers.get("BetterRewards-Signature") ?? "",
        now: clock,
      }),
    ).resolves.toBe(true);

    clock = new Date(clock.getTime() + 60 * 1000);
    responseStatus = 204;
    expect(await runWebhookDeliveryJob(deps())).toEqual({ delivered: 1, retried: 0, failed: 0 });

    // Marking paid again is a no-op and sends nothing new.
    expect(
      await markPayoutPaid(db, payout?.id ?? "", {
        reference: null,
        actorUserId: null,
        now: clock,
      }),
    ).toBe(false);
    expect(await db.$count(webhookDeliveries)).toBe(deliveriesBefore + 1);
  });

  it("a delivery that keeps failing is given up without touching the payout", async () => {
    const { payout: seededPayout } = await seedPendingPayout();
    await markPayoutPaid(db, seededPayout!.id, {
      reference: "sepa-seed",
      actorUserId: "usr_owner",
      now: clock,
    });
    const [delivery] = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.status, "pending"));
    await db
      .update(webhookDeliveries)
      .set({ status: "pending", attempts: WEBHOOK_MAX_ATTEMPTS - 1, nextAttemptAt: clock })
      .where(eq(webhookDeliveries.id, delivery?.id ?? ""));
    responseStatus = 410;
    const outcome = await runWebhookDeliveryJob(deps());
    expect(outcome.failed).toBeGreaterThanOrEqual(1);
    const [after] = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.id, delivery?.id ?? ""));
    expect(after?.status).toBe("failed");
    const [payout] = await db.select().from(payouts).where(eq(payouts.id, seededPayout!.id));
    expect(payout?.status).toBe("paid");
  });

  it("maintenance re-enqueues Stripe events that were never processed", async () => {
    await db.insert(billingEvents).values({
      id: "evt_stalled",
      eventType: "invoice.paid",
      provider: "stripe",
      environment: "Sandbox",
      providerCreatedAt: clock,
      receivedAt: new Date(clock.getTime() - 10 * 60 * 1000),
    });
    sent.length = 0;
    expect(await runMaintenanceJob(deps())).toEqual({ requeued: 1, prunedWebhookDeliveries: 0 });
    expect(sent).toEqual([{ name: "stripe-event", data: { eventId: "evt_stalled" } }]);
  });

  it("maintenance prunes finished deliveries older than 90 days, never pending ones", async () => {
    const day = 24 * 60 * 60 * 1000;
    const payload = { id: "evt_prune", type: "commission.created", created: 0, data: {} };
    await db.insert(webhookDeliveries).values([
      {
        id: "whd_old_succeeded",
        endpointId: "whe_test",
        eventId: "evt_prune_old_ok",
        eventType: "commission.created",
        payload,
        status: "succeeded",
        createdAt: new Date(clock.getTime() - 91 * day),
      },
      {
        id: "whd_old_failed",
        endpointId: "whe_test",
        eventId: "evt_prune_old_bad",
        eventType: "commission.created",
        payload,
        status: "failed",
        createdAt: new Date(clock.getTime() - 91 * day),
      },
      {
        id: "whd_old_pending",
        endpointId: "whe_test",
        eventId: "evt_prune_old_pending",
        eventType: "commission.created",
        payload,
        status: "pending",
        createdAt: new Date(clock.getTime() - 91 * day),
      },
      {
        id: "whd_recent",
        endpointId: "whe_test",
        eventId: "evt_prune_recent",
        eventType: "commission.created",
        payload,
        status: "succeeded",
        createdAt: new Date(clock.getTime() - 89 * day),
      },
    ]);
    const outcome = await runMaintenanceJob(deps());
    expect(outcome.prunedWebhookDeliveries).toBe(2);
    const left = await db.select({ id: webhookDeliveries.id }).from(webhookDeliveries);
    const ids = left.map((row) => row.id);
    expect(ids).not.toContain("whd_old_succeeded");
    expect(ids).not.toContain("whd_old_failed");
    expect(ids).toContain("whd_old_pending");
    expect(ids).toContain("whd_recent");
    // The other tests of this file count deliveries, in any order.
    await db.delete(webhookDeliveries).where(eq(webhookDeliveries.eventType, "commission.created"));
  });

  it("maintenance deletes expired sessions and keeps live ones", async () => {
    await db.insert(sessions).values([
      {
        id: "ses_expired",
        userId: "usr_owner",
        token: "tok_expired",
        expiresAt: new Date(clock.getTime() - 1000),
      },
      {
        id: "ses_live",
        userId: "usr_owner",
        token: "tok_live",
        expiresAt: new Date(clock.getTime() + 60 * 60 * 1000),
      },
    ]);
    await runMaintenanceJob(deps());
    const left = await db.select({ id: sessions.id }).from(sessions);
    expect(left.map((row) => row.id)).toEqual(["ses_live"]);
  });
});
