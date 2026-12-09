import { referralMetadata } from "@betterrewards/sdk";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  commissionEntries,
  referralCodes,
  referrals,
  settings,
  users,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { installCheckClickId } from "~/server/services/install";
import { createPartner } from "~/server/services/partners";
import { createProgram } from "~/server/services/programs";
import { ingestStripeWebhook } from "~/server/billing/providers/stripe/ingest";
import { processStripeEvent } from "~/server/billing/providers/stripe/process";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import {
  chargeRefunded,
  checkoutSessionCompleted,
  FakeStripeGateway,
  invoicePaid,
  paymentIntentSucceeded,
  signedRequest,
  stripe,
  stripeEvent,
  TEST_WEBHOOK_SECRET,
} from "../fixtures/stripe";
import { createTestDatabase, hasTestDatabase } from "../helpers/test-db";

const AUTH_SECRET = "p".repeat(32);
const T0 = new Date("2026-04-01T12:00:00.000Z");

describe.skipIf(!hasTestDatabase)("one-time checkout fallback and PaymentIntent support", () => {
  let db: Database;
  let drop: () => Promise<void>;
  const gateway = new FakeStripeGateway();
  const sent: { name: string; data: { eventId: string } }[] = [];
  const jobs: JobSender = {
    send: async (name, data) => {
      sent.push({ name, data: data as { eventId: string } });
      return "job";
    },
  };
  let partnerId = "";
  let clickId = "";

  async function deliver(event: ReturnType<typeof stripeEvent>, now = T0) {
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
    return processStripeEvent(
      { db, gateway, now: () => now, installCheckClickId: installCheckClickId(AUTH_SECRET) },
      queued[0]?.data.eventId ?? "",
    );
  }

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db.insert(users).values({ id: "usr_owner", email: "owner@example.com", role: "owner" });
    const programId = await createProgram(
      db,
      null,
      {
        name: "One-time & Elements",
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
        name: "Grace Elements",
        email: "grace@example.com",
        programId,
        externalId: null,
        approve: true,
      },
      "usr_owner",
    );
    const [code] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    const active = await findActiveCode(db, code?.code ?? "");
    clickId = await recordClick(db, {
      code: active!,
      source: "snippet",
      userAgent: "Mozilla/5.0",
      ip: "203.0.113.20",
      authSecret: AUTH_SECRET,
    });
  });

  afterAll(async () => {
    await drop?.();
  });

  it("attributes a one-time Checkout Session via Customer metadata when the session carries no click id", async () => {
    gateway.customerMetadata.set("cus_checkout_fallback", referralMetadata(clickId));
    gateway.checkoutLineItems.set("cs_fallback", [
      { amount: 10_000, taxAmount: 1_000, stripeProductId: "prod_pro" },
    ]);

    const outcome = await deliver(
      stripeEvent(
        "checkout.session.completed",
        checkoutSessionCompleted({
          id: "cs_fallback",
          mode: "payment",
          paymentIntent: "pi_checkout_fallback",
          customer: "cus_checkout_fallback",
          clientReferenceId: null,
          metadata: {},
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(outcome).toMatchObject({ result: "earned", amount: 1_800, decision: "new_click" });
  });

  it("credits a standalone PaymentIntent with metadata.betterrewards_referral and reverses on refund", async () => {
    const outcome = await deliver(
      stripeEvent(
        "payment_intent.succeeded",
        paymentIntentSucceeded({
          id: "pi_direct_1",
          amount: 5_000,
          customer: "cus_pi_direct",
          metadata: referralMetadata(clickId),
          receiptEmail: "buyer@example.com",
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(outcome).toMatchObject({ result: "earned", amount: 1_000, decision: "new_click" });

    // A partial refund on the same PaymentIntent reverses proportionally.
    const refund = await deliver(
      stripeEvent(
        "charge.refunded",
        chargeRefunded({
          id: "ch_direct_1",
          paymentIntent: "pi_direct_1",
          amount: 5_000,
          refunded: 2_500,
          customer: "cus_pi_direct",
        }),
        T0,
      ),
    );
    expect(refund).toMatchObject({ result: "reversed", amount: -500 });

    const rows = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.referralId, String(outcome.referralId)))
      .orderBy(asc(commissionEntries.createdAt));
    expect(rows.map((r) => [r.kind, r.amount])).toEqual([
      ["earning", 1_000],
      ["reversal", -500],
    ]);
  });

  it("credits a guest PaymentIntent (no Stripe Customer) and supports refund reversal", async () => {
    const outcome = await deliver(
      stripeEvent(
        "payment_intent.succeeded",
        paymentIntentSucceeded({
          id: "pi_guest_1",
          amount: 4_000,
          customer: null,
          metadata: referralMetadata(clickId),
          receiptEmail: "guest@example.com",
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(outcome).toMatchObject({ result: "earned", amount: 800, decision: "new_click" });

    const [ref] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.stripeCustomerId, "guest:pi_guest_1"));
    expect(ref).toMatchObject({ partnerId, source: "click", clickId });

    const refund = await deliver(
      stripeEvent(
        "charge.refunded",
        chargeRefunded({
          id: "ch_guest_1",
          paymentIntent: "pi_guest_1",
          amount: 4_000,
          refunded: 4_000,
        }),
        T0,
      ),
    );
    // A full refund reverses all of it (a refund can still fail and give it back).
    expect(refund).toMatchObject({ result: "reversed", amount: -800 });
  });

  it("attributes a standalone PaymentIntent via Customer metadata fallback and credits repeat purchases", async () => {
    gateway.customerMetadata.set("cus_pi_signup", referralMetadata(clickId));

    const first = await deliver(
      stripeEvent(
        "payment_intent.succeeded",
        paymentIntentSucceeded({
          id: "pi_signup_1",
          amount: 3_000,
          customer: "cus_pi_signup",
          metadata: {},
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(first).toMatchObject({ result: "earned", amount: 600, decision: "new_click" });

    // Repeat purchase later without any click metadata still credits the existing referral.
    gateway.customerMetadata.delete("cus_pi_signup");
    const repeat = await deliver(
      stripeEvent(
        "payment_intent.succeeded",
        paymentIntentSucceeded({
          id: "pi_signup_2",
          amount: 6_000,
          customer: "cus_pi_signup",
          metadata: {},
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(repeat).toMatchObject({ result: "earned", amount: 1_200, decision: "existing" });
  });

  it("skips PaymentIntents owned by a Checkout Session or Invoice to prevent double-counting", async () => {
    // 1. Checkout-owned PaymentIntent arriving BEFORE checkout.session.completed
    gateway.checkoutPaymentIntents.add("pi_from_checkout");
    gateway.checkoutLineItems.set("cs_owned", [
      { amount: 10_000, taxAmount: 2_000, stripeProductId: "prod_pro" },
    ]);

    const skippedCheckout = await deliver(
      stripeEvent(
        "payment_intent.succeeded",
        paymentIntentSucceeded({
          id: "pi_from_checkout",
          amount: 10_000,
          customer: "cus_checkout_owned",
          metadata: referralMetadata(clickId),
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(skippedCheckout).toEqual({ result: "skipped", reason: "handled_by_checkout" });

    // Checkout handler then runs with exact tax deduction (10_000 - 2_000 = 8_000 -> 1_600)
    const fromCheckout = await deliver(
      stripeEvent(
        "checkout.session.completed",
        checkoutSessionCompleted({
          id: "cs_owned",
          mode: "payment",
          paymentIntent: "pi_from_checkout",
          customer: "cus_checkout_owned",
          clientReferenceId: clickId,
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(fromCheckout).toMatchObject({ result: "earned", amount: 1_600 });

    // 2. Invoice-owned PaymentIntent (modern InvoicePayments API lookup)
    gateway.invoicePaymentIntents.set("in_owned", "pi_from_invoice");
    const skippedInvoice = await deliver(
      stripeEvent(
        "payment_intent.succeeded",
        paymentIntentSucceeded({
          id: "pi_from_invoice",
          amount: 5_000,
          customer: "cus_inv_owned",
          metadata: referralMetadata(clickId),
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(skippedInvoice).toEqual({ result: "skipped", reason: "handled_by_invoice" });

    // 3. Invoice-owned PaymentIntent (legacy top-level pi.invoice field)
    const skippedLegacyInvoice = await deliver(
      stripeEvent(
        "payment_intent.succeeded",
        paymentIntentSucceeded({
          id: "pi_from_legacy_invoice",
          amount: 5_000,
          customer: "cus_inv_owned",
          metadata: referralMetadata(clickId),
          invoice: "in_legacy",
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(skippedLegacyInvoice).toEqual({ result: "skipped", reason: "handled_by_invoice" });

    // And the real invoice.paid event still earns cleanly.
    gateway.customerMetadata.set("cus_inv_owned", referralMetadata(clickId));
    const fromInvoice = await deliver(
      stripeEvent(
        "invoice.paid",
        invoicePaid({
          id: "in_owned",
          customer: "cus_inv_owned",
          subscription: "sub_owned",
          amount: 5_000,
          product: "prod_pro",
          paidAt: T0,
          billingReason: "subscription_create",
        }),
        T0,
      ),
    );
    expect(fromInvoice).toMatchObject({ result: "earned", amount: 1_000 });
  });

  it("blocks self-referrals, respects br_product_id filtering, settles foreign currencies, and supports install check", async () => {
    // Self-referral via receipt_email
    const selfByReceipt = await deliver(
      stripeEvent(
        "payment_intent.succeeded",
        paymentIntentSucceeded({
          id: "pi_self_1",
          amount: 5_000,
          customer: null,
          metadata: referralMetadata(clickId),
          receiptEmail: "grace+test@example.com",
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(selfByReceipt).toEqual({ result: "unattributed", reason: "self_referral" });

    // Self-referral via customer email lookup when receipt_email is absent
    gateway.customerEmails.set("cus_self_pi", "GRACE@example.com");
    const selfByCustomer = await deliver(
      stripeEvent(
        "payment_intent.succeeded",
        paymentIntentSucceeded({
          id: "pi_self_2",
          amount: 5_000,
          customer: "cus_self_pi",
          metadata: referralMetadata(clickId),
          receiptEmail: null,
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(selfByCustomer).toEqual({ result: "unattributed", reason: "self_referral" });

    // Product eligibility via optional metadata.br_product_id
    const ineligible = await deliver(
      stripeEvent(
        "payment_intent.succeeded",
        paymentIntentSucceeded({
          id: "pi_ineligible",
          amount: 5_000,
          customer: "cus_prod_check",
          metadata: { ...referralMetadata(clickId), br_product_id: "prod_other" },
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(ineligible).toMatchObject({ result: "skipped", reason: "no_commissionable_revenue" });

    const eligible = await deliver(
      stripeEvent(
        "payment_intent.succeeded",
        paymentIntentSucceeded({
          id: "pi_eligible",
          amount: 5_000,
          customer: "cus_prod_check",
          metadata: { ...referralMetadata(clickId), br_product_id: "prod_pro" },
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(eligible).toMatchObject({ result: "earned", amount: 1_000 });

    // A payment in another currency earns in that currency: nothing is converted
    const eur = await deliver(
      stripeEvent(
        "payment_intent.succeeded",
        paymentIntentSucceeded({
          id: "pi_eur",
          amount: 10_000,
          currency: "eur",
          customer: null,
          metadata: referralMetadata(clickId),
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(eur).toMatchObject({ result: "earned", amount: 2_000 });
    const [eurEntry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, "pi_eur"));
    expect(eurEntry?.currency).toBe("eur");

    // Owner install check via PaymentIntent
    const check = await deliver(
      stripeEvent(
        "payment_intent.succeeded",
        paymentIntentSucceeded({
          id: "pi_install_check",
          amount: 100,
          customer: null,
          metadata: referralMetadata(installCheckClickId(AUTH_SECRET)),
          createdAt: T0,
        }),
        T0,
      ),
    );
    expect(check).toEqual({ result: "unattributed", reason: "install_check" });
    const [cfg] = await db.select().from(settings);
    expect(cfg?.attributionVerifiedAt).toBeInstanceOf(Date);
  });

  it("retries fresh out-of-order guest refunds, caps invoice commission at amount_paid, and supports legacy price.product fallback", async () => {
    // 1. Out-of-order guest refund (customer: null) retries while fresh, then skips once stale
    await expect(
      deliver(
        stripeEvent(
          "charge.refunded",
          chargeRefunded({
            id: "ch_guest_early",
            paymentIntent: "pi_guest_early",
            amount: 4_000,
            refunded: 4_000,
          }),
          T0,
        ),
      ),
    ).rejects.toThrow(/retrying/);
    expect(
      await deliver(
        stripeEvent(
          "charge.refunded",
          chargeRefunded({
            id: "ch_guest_stale",
            paymentIntent: "pi_guest_stale",
            amount: 4_000,
            refunded: 4_000,
          }),
          new Date(T0.getTime() - 20 * 60 * 1000),
        ),
      ),
    ).toMatchObject({ result: "skipped", reason: "no_earning_for_payment" });

    // 2. Invoice with customer credit balance (amount_paid 2000 < net line total 5000) scales to amount_paid
    gateway.customerMetadata.set("cus_credit_bal", referralMetadata(clickId));
    gateway.invoicePaymentIntents.set("in_credit_bal", "pi_credit_bal");
    const creditOutcome = await deliver(
      stripeEvent(
        "invoice.paid",
        {
          ...invoicePaid({
            id: "in_credit_bal",
            customer: "cus_credit_bal",
            subscription: "sub_credit_bal",
            amount: 2_000,
            product: "prod_pro",
            paidAt: T0,
            billingReason: "subscription_cycle",
          }),
          lines: {
            has_more: false,
            data: [
              {
                amount: 5_000,
                discount_amounts: [],
                taxes: [],
                pricing: { price_details: { product: "prod_pro" } },
              },
            ],
          },
        },
        T0,
      ),
    );
    expect(creditOutcome).toMatchObject({ result: "earned", amount: 400 }); // 20% of 2_000 paid

    // 3. Legacy Stripe API line.price.product fallback respects eligibleStripeProductIds
    gateway.customerMetadata.set("cus_legacy_line", referralMetadata(clickId));
    gateway.invoicePaymentIntents.set("in_legacy_line", "pi_legacy_line");
    const legacyIneligible = await deliver(
      stripeEvent(
        "invoice.paid",
        {
          ...invoicePaid({
            id: "in_legacy_line",
            customer: "cus_legacy_line",
            subscription: "sub_legacy_line",
            amount: 5_000,
            product: "prod_other",
            paidAt: T0,
            billingReason: "subscription_create",
          }),
          lines: {
            has_more: false,
            data: [
              {
                amount: 5_000,
                discount_amounts: [],
                taxes: [],
                price: { product: "prod_other" },
              } as never,
            ],
          },
        },
        T0,
      ),
    );
    expect(legacyIneligible).toMatchObject({
      result: "skipped",
      reason: "no_commissionable_revenue",
    });
  });
});
