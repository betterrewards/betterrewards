import {
  createEarning,
  createId,
  verifyWebhookSignature,
  WEBHOOK_MAX_ATTEMPTS,
} from "@better-rewards/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  commissionEntries,
  payoutItems,
  payouts,
  referrals,
  stripeEvents,
  users,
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
import { createPartner } from "~/server/services/partners";
import { createProgram } from "~/server/services/programs";
import { endpointSecret } from "~/server/services/webhooks";
import { createTestDatabase, hasTestDatabase } from "../helpers/test-db";

const DAY = 24 * 60 * 60 * 1000;
const AUTH_SECRET = "y".repeat(40);

describe.skipIf(!hasTestDatabase)("worker jobs", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let clock = new Date("2026-05-01T00:00:00.000Z");
  const sent: { name: string; data: object }[] = [];
  const requests: { url: string; headers: Headers; body: string }[] = [];
  let responseStatus = 500;
  let partnerId = "";
  let referralId = "";

  const deps = (): JobDeps => ({
    db,
    gateway: null,
    jobs: {
      send: async (name, data) => {
        sent.push({ name, data });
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

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db.insert(users).values({ id: "usr_owner", email: "owner@example.com", role: "owner" });
    const programId = await createProgram(
      db,
      null,
      {
        name: "Bounty",
        destinationUrl: "https://saas.example.com/",
        rate: { type: "flat", amount: 2_500, currency: "eur" },
        duration: { kind: "first_payment" },
        holdDays: 10,
        attributionWindowDays: 30,
        discount: null,
        eligibleStripeProductIds: [],
      },
      "usr_owner",
    );
    partnerId = await createPartner(
      db,
      null,
      {
        name: "Lin Example",
        email: "lin@example.com",
        programId,
        externalId: "acct-77",
        approve: true,
      },
      "usr_owner",
    );
    referralId = createId("ref");
    await db
      .insert(referrals)
      .values({ id: referralId, partnerId, stripeCustomerId: "cus_worker", source: "manual" });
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

  it("the webhook payout adapter sends a signed payout.confirmed and retries on errors", async () => {
    const { batchId } = await runPayoutBatchJob(deps(), "webhook");
    expect(batchId).not.toBeNull();
    expect(sent.at(-1)?.name).toBe("webhook-delivery");
    const [payout] = await db.select().from(payouts);
    expect(payout).toMatchObject({ status: "submitted", amount: 2_500, currency: "eur" });

    responseStatus = 500;
    expect(await runWebhookDeliveryJob(deps())).toEqual({ delivered: 0, retried: 1, failed: 0 });
    // Not due again until the backoff elapses.
    expect(await runWebhookDeliveryJob(deps())).toEqual({ delivered: 0, retried: 0, failed: 0 });

    const request = requests[0];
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
        partner_external_id: "acct-77",
        currency: "eur",
        amount: 2_500,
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
    const [paid] = await db.select().from(payouts);
    expect(paid).toMatchObject({ status: "paid", reference: `webhook:${body.id}` });
    const [entry] = await db.select().from(commissionEntries);
    expect(entry?.state).toBe("paid");
  });

  it("gives up after the last attempt, fails the payout and releases its entries", async () => {
    await addApprovedEarning("pi_w2", 2_500);
    await runApproveDueJob(deps());
    await runPayoutBatchJob(deps(), "webhook");
    const [delivery] = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.status, "pending"));
    await db
      .update(webhookDeliveries)
      .set({ attempts: WEBHOOK_MAX_ATTEMPTS - 1 })
      .where(eq(webhookDeliveries.id, delivery?.id ?? ""));

    responseStatus = 410;
    expect(await runWebhookDeliveryJob(deps())).toEqual({ delivered: 0, retried: 0, failed: 1 });
    const failed = await db.select().from(payouts).where(eq(payouts.status, "failed"));
    expect(failed).toHaveLength(1);
    expect(
      await db
        .select()
        .from(payoutItems)
        .where(eq(payoutItems.payoutId, failed[0]?.id ?? "")),
    ).toEqual([]);
    // The entry is approved again and payable in the next batch.
    const approved = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.state, "approved"));
    expect(approved.map((e) => e.paymentKey)).toEqual(["pi_w2"]);
  });

  it("maintenance re-enqueues Stripe events that were never processed", async () => {
    await db.insert(stripeEvents).values({
      id: "evt_stalled",
      type: "invoice.paid",
      livemode: false,
      stripeCreatedAt: clock,
      receivedAt: new Date(clock.getTime() - 10 * 60 * 1000),
    });
    sent.length = 0;
    expect(await runMaintenanceJob(deps())).toEqual({ requeued: 1 });
    expect(sent).toEqual([{ name: "stripe-event", data: { eventId: "evt_stalled" } }]);
  });
});
