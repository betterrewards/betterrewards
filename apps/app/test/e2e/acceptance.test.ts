import { referralMetadata } from "@betterrewards/sdk";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  commissionEntries,
  commissionEntryEvents,
  payoutBatches,
  payouts,
  referralCodes,
  referrals,
  stripeEvents,
  users,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { approveDueEntries } from "~/server/services/ledger";
import { createPartner } from "~/server/services/partners";
import { createPayoutBatch, markPayoutPaid, payoutBatchCsv } from "~/server/services/payouts";
import { createProgram } from "~/server/services/programs";
import { ingestStripeWebhook } from "~/server/billing/providers/stripe/ingest";
import { processStripeEvent } from "~/server/billing/providers/stripe/process";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import {
  chargeRefunded,
  FakeStripeGateway,
  invoicePaid,
  signedRequest,
  stripe,
  stripeEvent,
  TEST_WEBHOOK_SECRET,
} from "../fixtures/stripe";
import { createTestDatabase, hasTestDatabase } from "../helpers/test-db";

const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-03-01T12:00:00.000Z");

/**
 * Acceptance flow from the migration brief, end to end against Postgres with signed Stripe
 * test-mode events:
 * click -> signup attribution -> invoice.paid -> pending commission -> approved after hold
 * -> refund reversal -> CSV payout export -> mark paid.
 *
 * Per decision Q4, a refund only reverses a commission that is still pending, so the reversal
 * is exercised on the renewal's pending commission and a refund of the approved first payment
 * is shown to change nothing.
 */
describe.skipIf(!hasTestDatabase)("acceptance: referral to paid payout", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let clock = T0;
  const gateway = new FakeStripeGateway();
  const sent: { name: string; data: { eventId: string } }[] = [];
  const jobs: JobSender = {
    send: async (name, data) => {
      sent.push({ name, data: data as { eventId: string } });
      return "job";
    },
  };
  const deps = () => ({ db, gateway, now: () => clock });

  /** Webhook route logic, then the worker job for whatever it enqueued. */
  async function deliver(event: ReturnType<typeof stripeEvent>) {
    const before = sent.length;
    const response = await ingestStripeWebhook({
      request: signedRequest(event),
      stripe,
      webhookSecret: TEST_WEBHOOK_SECRET,
      db,
      jobs,
    });
    expect(response.status).toBe(200);
    const queued = sent.slice(before);
    expect(queued).toHaveLength(1);
    return processStripeEvent(deps(), queued[0]?.data.eventId ?? "");
  }

  const entries = () =>
    db.select().from(commissionEntries).orderBy(asc(commissionEntries.createdAt));

  let partnerId = "";
  let clickId = "";

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db.insert(users).values({ id: "usr_owner", email: "owner@example.com", role: "owner" });
    const programId = await createProgram(
      db,
      null,
      {
        name: "Partners",
        destinationUrl: "https://saas.example.com/",
        rate: { type: "percent", bps: 2000 },
        duration: { kind: "lifetime" },
        holdDays: 30,
        attributionWindowDays: 30,
        discount: null,
        eligibleStripeProductIds: ["prod_pro"],
      },
      "usr_owner",
    );
    partnerId = await createPartner(
      db,
      null,
      {
        name: "Ada Example",
        email: "ada@example.com",
        programId,
        externalId: "ext-ada",
        approve: true,
      },
      "usr_owner",
    );
  });

  afterAll(async () => {
    await drop?.();
  });

  it("1. records a click for the partner's ?via= code", async () => {
    const [code] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    expect(code?.code).toBe("adaexample");

    const active = await findActiveCode(db, "AdaExample");
    expect(active).not.toBeNull();
    clickId = await recordClick(db, {
      code: active!,
      source: "snippet",
      landingUrl: "https://saas.example.com/?via=adaexample",
      referrer: "https://video.example.org/watch",
      userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Safari/605.1.15",
      ip: "203.0.113.7",
      authSecret: "x".repeat(32),
    });
    expect(clickId).toMatch(/^clk_[0-9a-f]{32}$/);
  });

  it("2. signup: the SDK writes the click id onto the Stripe customer", () => {
    gateway.customerMetadata.set("cus_ada_1", referralMetadata(clickId));
    expect(gateway.customerMetadata.get("cus_ada_1")).toEqual({ betterrewards_referral: clickId });
  });

  it("3. invoice.paid attributes the customer and creates a pending commission", async () => {
    clock = new Date(T0.getTime() + 2 * DAY);
    gateway.invoicePaymentIntents.set("in_first", "pi_first");
    const event = stripeEvent(
      "invoice.paid",
      invoicePaid({
        id: "in_first",
        customer: "cus_ada_1",
        subscription: "sub_ada_1",
        amount: 5_000,
        product: "prod_pro",
        paidAt: clock,
        billingReason: "subscription_create",
      }),
      clock,
    );
    const outcome = await deliver(event);
    expect(outcome).toMatchObject({ result: "earned", amount: 1_000, decision: "new_click" });

    const [referral] = await db.select().from(referrals);
    expect(referral).toMatchObject({
      partnerId,
      stripeCustomerId: "cus_ada_1",
      source: "click",
      clickId,
    });
    const [entry] = await entries();
    expect(entry).toMatchObject({
      kind: "earning",
      amount: 1_000,
      currency: "usd",
      state: "pending",
    });

    // A redelivery of the same event is acknowledged but not processed twice.
    const again = await ingestStripeWebhook({
      request: signedRequest(event),
      stripe,
      webhookSecret: TEST_WEBHOOK_SECRET,
      db,
      jobs,
    });
    expect(await again.json()).toEqual({ received: true, duplicate: true });
    expect(await entries()).toHaveLength(1);

    // Customer data from Stripe is not retained after processing.
    const [stored] = await db.select().from(stripeEvents).where(eq(stripeEvents.id, event.id));
    expect(stored).toMatchObject({ status: "processed", payload: null });
  });

  it("rejects a webhook with a bad signature", async () => {
    const event = stripeEvent("invoice.paid", { id: "in_forged" }, clock);
    const response = await ingestStripeWebhook({
      request: signedRequest(event),
      stripe,
      webhookSecret: "whsec_some_other_secret",
      db,
      jobs,
    });
    expect(response.status).toBe(400);
  });

  it("4. approves the commission only after the hold period", async () => {
    const [entry] = await entries();
    expect(await approveDueEntries(db, new Date(entry!.availableAt.getTime() - 1))).toBe(0);
    expect(await approveDueEntries(db, entry!.availableAt)).toBe(1);
    expect((await entries())[0]?.state).toBe("approved");
  });

  it("5a. a refund after approval does not change the commission (decision Q4)", async () => {
    clock = new Date(T0.getTime() + 40 * DAY);
    const outcome = await deliver(
      stripeEvent(
        "charge.refunded",
        chargeRefunded({
          id: "ch_first",
          paymentIntent: "pi_first",
          amount: 5_000,
          refunded: 5_000,
        }),
        clock,
      ),
    );
    expect(outcome).toMatchObject({ result: "skipped", reason: "frozen_after_approval" });
    expect((await entries()).map((e) => [e.amount, e.state])).toEqual([[1_000, "approved"]]);
  });

  it("5b. a renewal is attributed without the cookie, and its refund is reversed while pending", async () => {
    gateway.customerMetadata.delete("cus_ada_1");
    clock = new Date(T0.getTime() + 32 * DAY);
    gateway.invoicePaymentIntents.set("in_renewal", "pi_renewal");
    const renewal = await deliver(
      stripeEvent(
        "invoice.paid",
        invoicePaid({
          id: "in_renewal",
          customer: "cus_ada_1",
          subscription: "sub_ada_1",
          amount: 5_000,
          product: "prod_pro",
          paidAt: clock,
          billingReason: "subscription_cycle",
        }),
        clock,
      ),
    );
    expect(renewal).toMatchObject({ result: "earned", amount: 1_000, decision: "existing" });

    clock = new Date(T0.getTime() + 35 * DAY);
    const refund = await deliver(
      stripeEvent(
        "charge.refunded",
        chargeRefunded({
          id: "ch_renewal",
          paymentIntent: "pi_renewal",
          amount: 5_000,
          refunded: 2_500,
        }),
        clock,
      ),
    );
    expect(refund).toMatchObject({ result: "reversed", amount: -500 });

    const rows = await entries();
    expect(rows.map((e) => [e.kind, e.amount, e.state])).toEqual([
      ["earning", 1_000, "approved"],
      ["earning", 1_000, "pending"],
      ["reversal", -500, "pending"],
    ]);
    // The reversal matures with its earning.
    expect(rows[2]?.availableAt).toEqual(rows[1]?.availableAt);
    expect(await approveDueEntries(db, rows[1]!.availableAt)).toBe(2);
  });

  it("retries a refund that arrives before its payment, and skips refunds of unreferred customers", async () => {
    const early = stripeEvent(
      "charge.refunded",
      chargeRefunded({
        id: "ch_early",
        paymentIntent: "pi_not_yet_recorded",
        amount: 5_000,
        refunded: 5_000,
        customer: "cus_ada_1",
      }),
      clock,
    );
    await expect(deliver(early)).rejects.toThrow(/retrying/);
    const [failed] = await db.select().from(stripeEvents).where(eq(stripeEvents.id, early.id));
    expect(failed?.status).toBe("failed");

    // A customer with no referral yet may be one whose first payment is still on its way
    // (Stripe does not order events), so a fresh refund waits a little before it is skipped.
    const strangerRefund = chargeRefunded({
      id: "ch_stranger",
      paymentIntent: "pi_stranger",
      amount: 5_000,
      refunded: 5_000,
      customer: "cus_not_referred",
    });
    await expect(deliver(stripeEvent("charge.refunded", strangerRefund, clock))).rejects.toThrow(
      /retrying/,
    );
    const stranger = await deliver(
      stripeEvent("charge.refunded", strangerRefund, new Date(clock.getTime() - 20 * 60 * 1000)),
    );
    expect(stranger).toMatchObject({ result: "skipped", reason: "no_earning_for_payment" });
  });

  it("6. builds a payout batch and exports it as CSV", async () => {
    const batchId = await createPayoutBatch(db, { actorUserId: "usr_owner", now: clock });
    expect(batchId).not.toBeNull();
    const [payout] = await db.select().from(payouts);
    expect(payout).toMatchObject({ partnerId, currency: "usd", amount: 1_500, status: "pending" });

    const csv = await payoutBatchCsv(db, batchId!, "x".repeat(32));
    expect(csv.split("\r\n")[1]).toMatch(
      new RegExp(
        `^${payout!.id},${partnerId},ext-ada,Ada Example,ada@example.com,USD,15.00,1500,[^,]+,,,,$`,
      ),
    );

    // Entries already in a batch are not paid twice.
    expect(await createPayoutBatch(db, { actorUserId: null, now: clock })).toBeNull();
  });

  it("7. marking the payout paid settles every entry in it", async () => {
    const [payout] = await db.select().from(payouts);
    await markPayoutPaid(db, payout!.id, {
      reference: "bank-transfer-0001",
      actorUserId: "usr_owner",
      now: clock,
    });

    expect((await entries()).map((e) => e.state)).toEqual(["paid", "paid", "paid"]);
    const [paid] = await db.select().from(payouts);
    expect(paid).toMatchObject({ status: "paid", reference: "bank-transfer-0001" });
    const [batch] = await db.select().from(payoutBatches);
    expect(batch?.status).toBe("completed");

    // Every transition is in the append-only log.
    const firstId = (await entries())[0]!.id;
    const log = await db
      .select()
      .from(commissionEntryEvents)
      .where(eq(commissionEntryEvents.entryId, firstId))
      .orderBy(asc(commissionEntryEvents.createdAt));
    expect(log.map((event) => event.toState)).toEqual(["pending", "approved", "paid"]);
  });
});
