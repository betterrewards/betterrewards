import { CLICK_ENV } from "../helpers/clicks";
import { referralMetadata } from "@betterrewards/sdk";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { referralCodes } from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { approveDueEntries } from "~/server/services/ledger";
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
import { ledgerOf as readLedger } from "../helpers/ledger";

const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-05-01T12:00:00.000Z");

const dispute = (
  id: string,
  pay: { charge: string; paymentIntent: string },
  amount: number,
  status: string,
) => ({
  id,
  object: "dispute",
  amount,
  charge: pay.charge,
  payment_intent: pay.paymentIntent,
  status,
});

/**
 * A dispute appends a reversal for the disputed amount to the pending commission of the payment.
 * When the merchant wins it (or an inquiry closes without a chargeback) the money comes back, and
 * so does the commission: the reversal is voided, and any refund of the charge applied again. A
 * dispute opened after approval changes nothing (Q4). A refund that fails or is cancelled gives
 * its share back the same way.
 */
describe("Stripe disputes and failed refunds", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let clock = T0;
  const gateway = new FakeStripeGateway();
  const sent: { data: { eventId: string } }[] = [];
  const jobs: JobSender = {
    send: async (_name, data) => {
      sent.push({ data: data as { eventId: string } });
      return "job";
    },
  };
  let clickId = "";
  let payments = 0;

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
    const [queued] = sent.slice(before);
    return processStripeEvent(
      { db, gateway, now: () => clock, env: CLICK_ENV },
      queued?.data.eventId ?? "",
    );
  }

  /** A referred customer's $50.00 payment: a pending $10.00 commission. */
  async function payment() {
    payments += 1;
    const n = payments;
    const customer = `cus_dispute_${n}`;
    gateway.customerMetadata.set(customer, referralMetadata(clickId));
    gateway.invoicePaymentIntents.set(`in_dispute_${n}`, `pi_dispute_${n}`);
    gateway.charges.set(`ch_dispute_${n}`, {
      amount: 5_000,
      amountRefunded: 0,
      paymentIntentId: `pi_dispute_${n}`,
      customerId: customer,
    });
    const outcome = await deliver(
      stripeEvent(
        "invoice.paid",
        invoicePaid({
          id: `in_dispute_${n}`,
          customer,
          subscription: `sub_dispute_${n}`,
          amount: 5_000,
          product: "prod_pro",
          paidAt: clock,
          billingReason: "subscription_create",
        }),
        clock,
      ),
    );
    expect(outcome).toMatchObject({ result: "earned", amount: 1_000 });
    return { charge: `ch_dispute_${n}`, paymentIntent: `pi_dispute_${n}` };
  }

  /** The payment's earning, then its reversals: "kind amount state [reason]". */
  const ledgerOfForPayment = async (paymentIntent: string) => {
    const rows = await readLedger(db);
    const earning = rows.find((row) => row.kind === "earning" && row.paymentKey === paymentIntent);
    const text = (row: (typeof rows)[number]) =>
      `${row.kind} ${row.amount} ${row.state}${row.voidReason ? ` ${row.voidReason}` : ""}`;
    return [
      ...(earning ? [text(earning)] : []),
      ...rows
        .filter((row) => earning && row.reversesEntryId === earning.id)
        .map(text)
        .toSorted(),
    ];
  };

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    const programId = await createProgramForTest(db, { webProductIds: [] });
    const partnerId = await createPartnerForTest(db, programId, {
      name: "Dee Spute",
      email: "dee@example.com",
    });
    const [code] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    clickId = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: (await findActiveCode(db, code?.code ?? ""))!,
        source: "snippet",
        landingUrl: "https://saas.example.com/?via=deespute",
        userAgent: "Mozilla/5.0",
      },
    );
  });

  afterAll(async () => {
    await drop?.();
  });

  const open = (id: string, pay: { charge: string; paymentIntent: string }, amount = 5_000) =>
    deliver(
      stripeEvent("charge.dispute.created", dispute(id, pay, amount, "needs_response"), clock),
    );
  const close = (
    id: string,
    pay: { charge: string; paymentIntent: string },
    status: string,
    amount = 5_000,
  ) => stripeEvent("charge.dispute.closed", dispute(id, pay, amount, status), clock);

  it("a lost dispute keeps its reversal: the commission nets to nothing", async () => {
    const pay = await payment();
    expect(await open("dp_lost", pay)).toMatchObject({ result: "reversed", amount: -1_000 });
    expect(await deliver(close("dp_lost", pay, "lost"))).toMatchObject({
      result: "skipped",
      reason: "dispute_lost",
    });
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 pending",
      "reversal -1000 pending",
    ]);
  });

  it("a won dispute voids its reversal: the commission is back", async () => {
    const pay = await payment();
    await open("dp_won", pay);
    expect(await deliver(close("dp_won", pay, "won"))).toMatchObject({ result: "restored" });
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 pending",
      "reversal -1000 void dispute_won",
    ]);
    // Redelivered, the closing changes nothing more.
    expect(await deliver(close("dp_won", pay, "won"))).toMatchObject({
      result: "skipped",
      reason: "nothing_to_restore",
    });
  });

  it("a won partial dispute voids the part it reversed", async () => {
    const pay = await payment();
    await open("dp_part", pay, 2_500);
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 pending",
      "reversal -500 pending",
    ]);
    await deliver(close("dp_part", pay, "won", 2_500));
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 pending",
      "reversal -500 void dispute_won",
    ]);
  });

  const foreignPayment = async () => {
    const pay = await payment();
    gateway.charges.get(pay.charge)!.paidInOtherCurrency = true;
    return pay;
  };

  describe("of a payment made in another currency", () => {
    // Stripe leaves its conversion fee out of the dispute: $50.00 is disputed for $48.08.
    it("a dispute just below the payment reverses the whole commission, and a win restores it", async () => {
      const pay = await foreignPayment();
      expect(await open("dp_fx", pay, 4_808)).toMatchObject({ result: "reversed", amount: -1_000 });
      await deliver(close("dp_fx", pay, "won", 4_808));
      expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
        "earning 1000 pending",
        "reversal -1000 void dispute_won",
      ]);
    });

    it("after a partial refund, a dispute of the rest reverses the rest", async () => {
      const pay = await foreignPayment();
      await refundCharge(pay, 1_000);
      await open("dp_fx_rest", pay, 3_846);
      expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
        "earning 1000 pending",
        "reversal -200 pending",
        "reversal -800 pending",
      ]);
    });

    it("a partial dispute reverses only its share", async () => {
      const pay = await foreignPayment();
      expect(await open("dp_fx_part", pay, 4_400)).toMatchObject({ amount: -880 });
    });

    it("in the charge's own currency, a dispute just below the payment is a partial one", async () => {
      const pay = await payment();
      expect(await open("dp_same", pay, 4_800)).toMatchObject({ amount: -960 });
    });
  });

  it("a refund during the dispute still counts once the dispute is won", async () => {
    const pay = await payment();
    await open("dp_refund", pay);
    const charge = gateway.charges.get(pay.charge)!;
    charge.amountRefunded = 1_000;
    // The dispute's reversal already covers the whole commission.
    expect(
      await deliver(
        stripeEvent(
          "charge.refunded",
          chargeRefunded({
            id: pay.charge,
            paymentIntent: pay.paymentIntent,
            amount: 5_000,
            refunded: 1_000,
            customer: charge.customerId ?? "",
          }),
          clock,
        ),
      ),
    ).toMatchObject({ result: "skipped", reason: "already_reversed" });
    await deliver(close("dp_refund", pay, "won"));
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 pending",
      "reversal -1000 void dispute_won",
      "reversal -200 pending",
    ]);
  });

  it("a closing that arrives before the opening waits for it", async () => {
    const pay = await payment();
    const closed = close("dp_early", pay, "warning_closed");
    await expect(deliver(closed)).rejects.toThrow(/retrying/);
    await deliver(
      stripeEvent(
        "charge.dispute.created",
        dispute("dp_early", pay, 5_000, "warning_needs_response"),
        clock,
      ),
    );
    // The queue retries the closing.
    expect(
      await processStripeEvent({ db, gateway, now: () => clock, env: CLICK_ENV }, closed.id),
    ).toMatchObject({
      result: "restored",
    });
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 pending",
      "reversal -1000 void dispute_won",
    ]);
  });

  it("a dispute won after the hold voids its approved reversal", async () => {
    const pay = await payment();
    await open("dp_slow", pay);
    clock = new Date(clock.getTime() + 31 * DAY);
    await approveDueEntries(db, clock);
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 approved",
      "reversal -1000 approved",
    ]);
    await deliver(close("dp_slow", pay, "won"));
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 approved",
      "reversal -1000 void dispute_won",
    ]);
  });

  const refundCharge = (pay: { charge: string; paymentIntent: string }, refunded: number) => {
    gateway.charges.get(pay.charge)!.amountRefunded = refunded;
    return deliver(
      stripeEvent(
        "charge.refunded",
        chargeRefunded({
          id: pay.charge,
          paymentIntent: pay.paymentIntent,
          amount: 5_000,
          refunded,
          customer: gateway.charges.get(pay.charge)?.customerId ?? "",
        }),
        clock,
      ),
    );
  };
  /** Stripe reports the refund failed; the charge no longer counts it. */
  const refundUpdated = (
    id: string,
    pay: { charge: string; paymentIntent: string },
    amount: number,
    status: string,
    stillRefunded: number,
  ) => {
    gateway.charges.get(pay.charge)!.amountRefunded = stillRefunded;
    return deliver(
      stripeEvent(
        "charge.refund.updated",
        {
          id,
          object: "refund",
          amount,
          status,
          charge: pay.charge,
          payment_intent: pay.paymentIntent,
        },
        clock,
      ),
    );
  };

  it("a full refund reverses the commission, and its failure brings it back", async () => {
    const pay = await payment();
    expect(await refundCharge(pay, 5_000)).toMatchObject({ result: "reversed", amount: -1_000 });
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 pending",
      "reversal -1000 pending",
    ]);
    // Still pending at Stripe: nothing changes.
    expect(await refundUpdated("re_full", pay, 5_000, "pending", 5_000)).toMatchObject({
      result: "skipped",
      reason: "refund_pending",
    });
    expect(await refundUpdated("re_full_failed", pay, 5_000, "failed", 0)).toMatchObject({
      result: "restored",
    });
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 pending",
      "reversal -1000 void refund_failed",
    ]);
  });

  it("of two partial refunds, only the one that failed comes back", async () => {
    const pay = await payment();
    await refundCharge(pay, 1_000);
    await refundCharge(pay, 2_500);
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 pending",
      "reversal -200 pending",
      "reversal -300 pending",
    ]);
    // The second refund ($15.00) is cancelled; the first ($10.00) stands.
    expect(await refundUpdated("re_second", pay, 1_500, "canceled", 1_000)).toMatchObject({
      result: "restored",
    });
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 pending",
      "reversal -200 pending",
      "reversal -300 void refund_canceled",
    ]);
    // Redelivered, it changes nothing more.
    expect(await refundUpdated("re_second", pay, 1_500, "canceled", 1_000)).toMatchObject({
      result: "skipped",
      reason: "nothing_to_restore",
    });
  });

  it("a refund that fails after approval voids its approved reversal", async () => {
    const pay = await payment();
    await refundCharge(pay, 5_000);
    clock = new Date(clock.getTime() + 31 * DAY);
    await approveDueEntries(db, clock);
    await refundUpdated("re_late", pay, 5_000, "failed", 0);
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 approved",
      "reversal -1000 void refund_failed",
    ]);
  });

  it("a refund that fails during a dispute leaves the dispute's reversal alone", async () => {
    const pay = await payment();
    await refundCharge(pay, 1_000);
    await open("dp_refund_fail", pay, 4_000);
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 pending",
      "reversal -200 pending",
      "reversal -800 pending",
    ]);
    await refundUpdated("re_disputed", pay, 1_000, "failed", 0);
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual([
      "earning 1000 pending",
      "reversal -200 void refund_failed",
      "reversal -800 pending",
    ]);
  });

  it("a dispute opened after approval changes nothing, won or lost (decision Q4)", async () => {
    const pay = await payment();
    clock = new Date(clock.getTime() + 31 * DAY);
    await approveDueEntries(db, clock);
    expect(await open("dp_late", pay)).toMatchObject({
      result: "skipped",
      reason: "frozen_after_approval",
    });
    expect(await deliver(close("dp_late", pay, "won"))).toMatchObject({
      result: "skipped",
      reason: "nothing_to_restore",
    });
    expect(await ledgerOfForPayment(pay.paymentIntent)).toEqual(["earning 1000 approved"]);
  });
});
