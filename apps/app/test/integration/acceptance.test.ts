import { CLICK_ENV } from "../helpers/clicks";
import { referralMetadata } from "@betterrewards/sdk";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  commissionEntryEvents,
  payoutBatches,
  payouts,
  referralCodes,
  referrals,
  billingEvents,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { approveDueEntries } from "~/server/services/ledger";
import { createPayoutBatch, markPayoutPaid, payoutBatchCsv } from "~/server/services/payouts";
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
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { ledgerOf } from "../helpers/ledger";

const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-03-01T12:00:00.000Z");
const at = (days: number) => new Date(T0.getTime() + days * DAY);

/**
 * Acceptance flow from the migration brief, end to end against Postgres with signed Stripe
 * test-mode events: click -> signup attribution -> invoice.paid -> pending commission ->
 * approved after hold -> refund reversal -> CSV payout export -> mark paid.
 *
 * Per decision Q4, a refund only reverses a commission that is still pending, so the reversal
 * is exercised on the renewal's pending commission and a refund of the approved first payment
 * is shown to change nothing.
 *
 * Every test builds its own scenario (partner, click, customer) through `scenario()` and
 * asserts on that partner's ledger rows only, so tests are independent: order, isolation and
 * single-test reruns do not matter.
 */
describe("acceptance: referral to paid payout", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let programId = "";
  let clock = T0;
  const gateway = new FakeStripeGateway();
  const sent: { name: string; data: { eventId: string } }[] = [];
  const jobs: JobSender = {
    send: async (name, data) => {
      sent.push({ name, data: data as { eventId: string } });
      return "job";
    },
  };
  const deps = () => ({ db, gateway, now: () => clock, env: CLICK_ENV });

  /** Webhook route logic, then the worker job for whatever it enqueued, as of `now`. */
  async function deliver(event: ReturnType<typeof stripeEvent>, now: Date) {
    clock = now;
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

  type Scenario = { partnerId: string; clickId: string; customer: string; code: string };

  /** A fresh partner with a recorded click and the SDK metadata on their Stripe customer. */
  async function scenario(name: string): Promise<Scenario> {
    const key = name.split(" ")[0]!.toLowerCase();
    const partnerId = await createPartnerForTest(db, programId, {
      name,
      email: `${key}@example.com`,
      externalId: `ext-${key}`,
    });
    const [code] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    const active = await findActiveCode(db, name.replaceAll(" ", ""));
    const clickId = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: active!,
        source: "snippet",
        landingUrl: `https://saas.example.com/?via=${code?.code}`,
        referrer: "https://video.example.org/watch",
        userAgent: "Mozilla/5.0",
      },
    );
    const customer = `cus_${key}_1`;
    gateway.customerMetadata.set(customer, referralMetadata(clickId));
    return { partnerId, clickId, customer, code: code?.code ?? "" };
  }

  /** Delivers a paid subscription invoice for the scenario's customer. */
  async function earn(
    scn: Scenario,
    input: {
      invoice: string;
      paymentIntent: string;
      at: Date;
      billingReason: "subscription_create" | "subscription_cycle";
    },
  ) {
    gateway.invoicePaymentIntents.set(input.invoice, input.paymentIntent);
    return deliver(
      stripeEvent(
        "invoice.paid",
        invoicePaid({
          id: input.invoice,
          customer: scn.customer,
          subscription: `sub_${scn.customer}`,
          amount: 5_000,
          product: "prod_pro",
          paidAt: input.at,
          billingReason: input.billingReason,
        }),
        input.at,
      ),
      input.at,
    );
  }

  const entriesFor = (partnerId: string) => ledgerOf(db, { partnerId });

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    programId = await createProgramForTest(db);
  });

  afterAll(async () => {
    await drop?.();
  });

  it("records a click for the partner's ?via= code", async () => {
    const scn = await scenario("Ada Example");
    expect(scn.code).toBe("adaexample");
    expect(scn.clickId).toMatch(/^clk_[0-9a-f]{32}$/);
  });

  it("signup: the SDK writes the click id onto the Stripe customer", async () => {
    const scn = await scenario("Beth Example");
    expect(gateway.customerMetadata.get(scn.customer)).toEqual({
      betterrewards_referral: scn.clickId,
    });
  });

  it("invoice.paid attributes the customer and creates a pending commission", async () => {
    const scn = await scenario("Cara Example");
    const event = (() => {
      gateway.invoicePaymentIntents.set("in_cara_first", "pi_cara_first");
      return stripeEvent(
        "invoice.paid",
        invoicePaid({
          id: "in_cara_first",
          customer: scn.customer,
          subscription: `sub_${scn.customer}`,
          amount: 5_000,
          product: "prod_pro",
          paidAt: at(2),
          billingReason: "subscription_create",
        }),
        at(2),
      );
    })();
    const outcome = await deliver(event, at(2));
    expect(outcome).toMatchObject({ result: "earned", amount: 1_000, decision: "new_click" });

    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, scn.customer));
    expect(referral).toMatchObject({
      partnerId: scn.partnerId,
      customerKey: scn.customer,
      source: "click",
      clickId: scn.clickId,
    });
    const [entry] = await entriesFor(scn.partnerId);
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
    expect(await entriesFor(scn.partnerId)).toHaveLength(1);

    // Customer data from Stripe is not retained after processing.
    const [stored] = await db.select().from(billingEvents).where(eq(billingEvents.id, event.id));
    expect(stored).toMatchObject({ status: "processed", payload: null });
  });

  it("rejects a webhook with a bad signature", async () => {
    const event = stripeEvent("invoice.paid", { id: "in_forged" }, T0);
    const response = await ingestStripeWebhook({
      request: signedRequest(event),
      stripe,
      webhookSecret: "whsec_some_other_secret",
      db,
      jobs,
    });
    expect(response.status).toBe(400);
  });

  it("approves the commission only after the hold period", async () => {
    const scn = await scenario("Dana Example");
    await earn(scn, {
      invoice: "in_dana_first",
      paymentIntent: "pi_dana_first",
      at: at(2),
      billingReason: "subscription_create",
    });
    const [entry] = await entriesFor(scn.partnerId);
    await approveDueEntries(db, new Date(entry!.availableAt.getTime() - 1));
    expect((await entriesFor(scn.partnerId))[0]?.state).toBe("pending");
    await approveDueEntries(db, entry!.availableAt);
    expect((await entriesFor(scn.partnerId))[0]?.state).toBe("approved");
  });

  it("a refund after approval does not change the commission (decision Q4)", async () => {
    const scn = await scenario("Erin Example");
    await earn(scn, {
      invoice: "in_erin_first",
      paymentIntent: "pi_erin_first",
      at: at(2),
      billingReason: "subscription_create",
    });
    const [entry] = await entriesFor(scn.partnerId);
    await approveDueEntries(db, entry!.availableAt);

    const outcome = await deliver(
      stripeEvent(
        "charge.refunded",
        chargeRefunded({
          id: "ch_erin_first",
          paymentIntent: "pi_erin_first",
          amount: 5_000,
          refunded: 5_000,
        }),
        at(40),
      ),
      at(40),
    );
    expect(outcome).toMatchObject({ result: "skipped", reason: "frozen_after_approval" });
    expect((await entriesFor(scn.partnerId)).map((e) => [e.amount, e.state])).toEqual([
      [1_000, "approved"],
    ]);
  });

  it("a renewal is attributed without the cookie, and its refund is reversed while pending", async () => {
    const scn = await scenario("Fred Example");
    await earn(scn, {
      invoice: "in_fred_first",
      paymentIntent: "pi_fred_first",
      at: at(2),
      billingReason: "subscription_create",
    });
    const [first] = await entriesFor(scn.partnerId);
    await approveDueEntries(db, first!.availableAt);

    gateway.customerMetadata.delete(scn.customer);
    const renewal = await earn(scn, {
      invoice: "in_fred_renewal",
      paymentIntent: "pi_fred_renewal",
      at: at(32),
      billingReason: "subscription_cycle",
    });
    expect(renewal).toMatchObject({ result: "earned", amount: 1_000, decision: "existing" });

    const refund = await deliver(
      stripeEvent(
        "charge.refunded",
        chargeRefunded({
          id: "ch_fred_renewal",
          paymentIntent: "pi_fred_renewal",
          amount: 5_000,
          refunded: 2_500,
        }),
        at(35),
      ),
      at(35),
    );
    expect(refund).toMatchObject({ result: "reversed", amount: -500 });

    const rows = await entriesFor(scn.partnerId);
    expect(rows.map((e) => [e.kind, e.amount, e.state])).toEqual([
      ["earning", 1_000, "approved"],
      ["earning", 1_000, "pending"],
      ["reversal", -500, "pending"],
    ]);
    // The reversal matures with its earning.
    expect(rows[2]?.availableAt).toEqual(rows[1]?.availableAt);
    await approveDueEntries(db, rows[1]!.availableAt);
    expect((await entriesFor(scn.partnerId)).map((e) => e.state)).toEqual([
      "approved",
      "approved",
      "approved",
    ]);
  });

  it("retries a refund that arrives before its payment, and skips refunds of unreferred customers", async () => {
    const scn = await scenario("Gina Example");
    const now = at(40);
    const early = stripeEvent(
      "charge.refunded",
      chargeRefunded({
        id: "ch_gina_early",
        paymentIntent: "pi_gina_not_yet_recorded",
        amount: 5_000,
        refunded: 5_000,
        customer: scn.customer,
      }),
      now,
    );
    await expect(deliver(early, now)).rejects.toThrow(/retrying/);
    const [failed] = await db.select().from(billingEvents).where(eq(billingEvents.id, early.id));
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
    await expect(deliver(stripeEvent("charge.refunded", strangerRefund, now), now)).rejects.toThrow(
      /retrying/,
    );
    // The same event, now old enough that waiting for its payment no longer makes sense.
    const stranger = await deliver(
      stripeEvent("charge.refunded", strangerRefund, new Date(now.getTime() - 20 * 60 * 1000)),
      now,
    );
    expect(stranger).toMatchObject({ result: "skipped", reason: "no_earning_for_payment" });
  });

  it("builds a payout batch, exports it as CSV and settles every entry when marked paid", async () => {
    const scn = await scenario("Hank Example");
    await earn(scn, {
      invoice: "in_hank_first",
      paymentIntent: "pi_hank_first",
      at: at(2),
      billingReason: "subscription_create",
    });
    const [first] = await entriesFor(scn.partnerId);
    await approveDueEntries(db, first!.availableAt);
    await earn(scn, {
      invoice: "in_hank_renewal",
      paymentIntent: "pi_hank_renewal",
      at: at(32),
      billingReason: "subscription_cycle",
    });
    await deliver(
      stripeEvent(
        "charge.refunded",
        chargeRefunded({
          id: "ch_hank_renewal",
          paymentIntent: "pi_hank_renewal",
          amount: 5_000,
          refunded: 2_500,
        }),
        at(35),
      ),
      at(35),
    );
    const pending = (await entriesFor(scn.partnerId)).filter((e) => e.state === "pending");
    expect(pending).toHaveLength(2);
    await approveDueEntries(db, pending[0]!.availableAt);

    const now = at(70);
    const batchId = await createPayoutBatch(db, { actorUserId: "usr_owner", now });
    expect(batchId).not.toBeNull();
    const [payout] = await db.select().from(payouts).where(eq(payouts.partnerId, scn.partnerId));
    expect(payout).toMatchObject({
      partnerId: scn.partnerId,
      currency: "usd",
      amount: 1_500,
      status: "pending",
    });

    const csv = await payoutBatchCsv(db, batchId!, "x".repeat(32));
    expect(csv).toMatch(
      new RegExp(
        `^${payout!.id},${scn.partnerId},ext-hank,Hank Example,hank@example.com,USD,15\\.00,1500,[^,]+,,,,$`,
        "m",
      ),
    );

    // Entries already in a batch are not paid twice.
    expect(await createPayoutBatch(db, { actorUserId: null, now })).toBeNull();

    await markPayoutPaid(db, payout!.id, {
      reference: "bank-transfer-0001",
      actorUserId: "usr_owner",
      now,
    });
    // Other scenarios' approved entries may share the batch; settle them too, then the
    // batch completes.
    const inBatch = await db.select().from(payouts).where(eq(payouts.batchId, batchId!));
    for (const other of inBatch.filter(
      (row) => row.id !== payout!.id && row.status === "pending",
    )) {
      await markPayoutPaid(db, other.id, {
        reference: "bank-transfer-0001",
        actorUserId: "usr_owner",
        now,
      });
    }

    expect((await entriesFor(scn.partnerId)).map((e) => e.state)).toEqual(["paid", "paid", "paid"]);
    const [paid] = await db.select().from(payouts).where(eq(payouts.partnerId, scn.partnerId));
    expect(paid).toMatchObject({ status: "paid", reference: "bank-transfer-0001" });
    const [batch] = await db.select().from(payoutBatches).where(eq(payoutBatches.id, batchId!));
    expect(batch?.status).toBe("completed");

    // Every transition is in the append-only log.
    const firstId = (await entriesFor(scn.partnerId))[0]!.id;
    const log = await db
      .select()
      .from(commissionEntryEvents)
      .where(eq(commissionEntryEvents.entryId, firstId))
      .orderBy(asc(commissionEntryEvents.createdAt));
    expect(log.map((event) => event.toState)).toEqual(["pending", "approved", "paid"]);
  });
});
