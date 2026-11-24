import { convertToSettlementCurrency, settlePayment } from "@betterrewards/core";
import { referralMetadata } from "@betterrewards/sdk";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  STRIPE_OPTIONAL_RAK_PERMISSIONS,
  STRIPE_REQUIRED_RAK_PERMISSIONS,
  stripeRestrictedKeyUrl,
} from "~/lib/stripe-links";
import type { Database } from "~/server/db/index";
import {
  commissionEntries,
  commissionEntryItems,
  referralCodes,
  settings,
  users,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { approveDueEntries, balances } from "~/server/services/ledger";
import { createPartner } from "~/server/services/partners";
import { savePayeeDetails } from "~/server/services/payees";
import { payoutPreview } from "~/server/services/payouts";
import { createProgram } from "~/server/services/programs";
import { ingestStripeWebhook } from "~/server/stripe/ingest";
import { processStripeEvent } from "~/server/stripe/process";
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

const SECRET = "m".repeat(32);

describe("Stripe settlement currency math", () => {
  it("converts 0-decimal JPY and 2-decimal EUR into 2-decimal USD proportionally", () => {
    const jpyToUsd = {
      chargeAmount: 15_000, // ¥15,000 JPY
      chargeCurrency: "jpy",
      settledAmount: 9_840, // $98.40 USD
      settledCurrency: "usd",
      exchangeRate: 0.00656,
    };
    expect(convertToSettlementCurrency(15_000, jpyToUsd)).toBe(9_840);
    expect(convertToSettlementCurrency(10_000, jpyToUsd)).toBe(6_560);
    expect(convertToSettlementCurrency(1_000, jpyToUsd)).toBe(656);

    const settled = settlePayment(
      {
        paymentKey: "pi_jpy",
        currency: "jpy",
        occurredAt: new Date("2026-11-24T00:00:00Z"),
        lineItems: [
          { amount: 10_000, taxAmount: 1_000, stripeProductId: "prod_a" },
          { amount: 5_000, taxAmount: 0, stripeProductId: "prod_b" },
        ],
      },
      jpyToUsd,
    );
    expect(settled.currency).toBe("usd");
    expect(settled.lineItems).toEqual([
      { amount: 6_560, taxAmount: 656, stripeProductId: "prod_a" },
      { amount: 3_280, taxAmount: 0, stripeProductId: "prod_b" },
    ]);
  });

  it("leaves same-currency payments untouched", () => {
    const payment = {
      paymentKey: "pi_usd",
      currency: "usd",
      occurredAt: new Date("2026-11-24T00:00:00Z"),
      lineItems: [{ amount: 5_000, taxAmount: 500, stripeProductId: "prod_a" }],
    };
    const settled = settlePayment(payment, {
      chargeAmount: 5_000,
      chargeCurrency: "usd",
      settledAmount: 5_000,
      settledCurrency: "usd",
      exchangeRate: null,
    });
    expect(settled).toBe(payment);
  });

  it("builds pre-filled Stripe Restricted API Key links with all required and optional permissions", () => {
    const live = new URL(stripeRestrictedKeyUrl({ name: "betterrewards (Acme)" }));
    expect(live.origin + live.pathname).toBe("https://dashboard.stripe.com/apikeys/create");
    expect(live.searchParams.get("name")).toBe("betterrewards (Acme)");
    const perms = live.searchParams.getAll("permissions[]");
    for (const perm of STRIPE_REQUIRED_RAK_PERMISSIONS) expect(perms).toContain(perm);
    for (const perm of STRIPE_OPTIONAL_RAK_PERMISSIONS) expect(perms).toContain(perm);

    const test = new URL(stripeRestrictedKeyUrl({ testMode: true, includeOptional: false }));
    expect(test.origin + test.pathname).toBe("https://dashboard.stripe.com/test/apikeys/create");
    expect(test.searchParams.getAll("permissions[]")).toEqual([...STRIPE_REQUIRED_RAK_PERMISSIONS]);
  });
});

describe.skipIf(!hasTestDatabase)("multi-currency payments settled in Stripe home currency", () => {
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

  async function deliver(event: ReturnType<typeof stripeEvent>, now: Date) {
    const res = await ingestStripeWebhook({
      request: signedRequest(event),
      stripe,
      webhookSecret: TEST_WEBHOOK_SECRET,
      db,
      jobs,
    });
    expect(res.status).toBe(200);
    return processStripeEvent({ db, gateway, now: () => now }, sent.at(-1)?.data.eventId ?? "");
  }

  let percentPartnerId: string;
  let flatPartnerId: string;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db.insert(users).values([
      { id: "usr_owner", email: "owner@fx.test", name: "Owner", role: "owner" },
      { id: "usr_p1", email: "p1@fx.test", name: "P1", role: "partner" },
      { id: "usr_p2", email: "p2@fx.test", name: "P2", role: "partner" },
    ]);
    await db.update(settings).set({ payoutMinimums: { usd: 10_000 } });

    const percentProgram = await createProgram(
      db,
      null,
      {
        name: "Global Percent",
        destinationUrl: "https://fx.example.com",
        rate: { type: "percent", bps: 2000 },
        duration: { kind: "lifetime" },
        holdDays: 30,
        attributionWindowDays: 30,
        discount: null,
        eligibleStripeProductIds: [],
      },
      "usr_owner",
    );
    const flatProgram = await createProgram(
      db,
      null,
      {
        name: "Global Flat USD",
        destinationUrl: "https://fx.example.com/flat",
        rate: { type: "flat", amount: 2_500, currency: "usd" },
        duration: { kind: "first_payment" },
        holdDays: 30,
        attributionWindowDays: 30,
        discount: null,
        eligibleStripeProductIds: [],
      },
      "usr_owner",
    );

    percentPartnerId = await createPartner(
      db,
      null,
      {
        name: "Global Creator",
        email: "p1@fx.test",
        programId: percentProgram,
        externalId: null,
        approve: true,
      },
      "usr_owner",
    );
    flatPartnerId = await createPartner(
      db,
      null,
      {
        name: "Bounty Creator",
        email: "p2@fx.test",
        programId: flatProgram,
        externalId: null,
        approve: true,
      },
      "usr_owner",
    );
    await savePayeeDetails(db, SECRET, "usr_p1", { method: "wise", details: "p1@wise.test" });
    await savePayeeDetails(db, SECRET, "usr_p2", { method: "wise", details: "p2@wise.test" });
  });

  afterAll(async () => {
    await drop();
  });

  it("records JPY & EUR payments in USD settlement currency, handles JPY partial refunds, and enforces the $100 USD minimum", async () => {
    const now = new Date("2026-11-24T12:00:00Z");

    // 1. JPY subscription payment -> settled in USD ($98.40) -> 20% = $19.68 USD.
    const [p1Code] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, percentPartnerId));
    const active1 = await findActiveCode(db, p1Code?.code ?? "");
    const click1 = await recordClick(db, {
      code: active1!,
      source: "snippet",
      landingUrl: "https://fx.example.com",
      userAgent: "Mozilla/5.0 Chrome/130",
      ip: "203.0.113.10",
      authSecret: SECRET,
    });
    gateway.customerMetadata.set("cus_jpy", referralMetadata(click1));
    gateway.invoicePaymentIntents.set("in_jpy", "pi_jpy");
    gateway.paymentSettlements.set("pi_jpy", {
      chargeAmount: 15_000,
      chargeCurrency: "jpy",
      settledAmount: 9_840, // $98.40 USD
      settledCurrency: "usd",
      exchangeRate: 0.00656,
    });

    const jpyOutcome = await deliver(
      stripeEvent(
        "invoice.paid",
        invoicePaid({
          id: "in_jpy",
          customer: "cus_jpy",
          subscription: "sub_jpy",
          amount: 15_000,
          currency: "jpy",
          product: "prod_pro",
          paidAt: now,
          billingReason: "subscription_create",
        }),
        now,
      ),
      now,
    );
    expect(jpyOutcome).toMatchObject({ result: "earned", amount: 1_968 });

    const [jpyEntry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.partnerId, percentPartnerId));
    expect(jpyEntry).toMatchObject({
      currency: "usd",
      amount: 1_968,
      commissionableRevenue: 9_840,
    });
    const [jpyItem] = await db
      .select()
      .from(commissionEntryItems)
      .where(eq(commissionEntryItems.entryId, jpyEntry?.id ?? ""));
    expect(jpyItem?.amount).toBe(9_840);

    // 2. Partial 50% refund in JPY (¥7,500 of ¥15,000) reverses exactly -$9.84 USD.
    const refundOutcome = await deliver(
      stripeEvent(
        "charge.refunded",
        chargeRefunded({
          id: "ch_jpy",
          paymentIntent: "pi_jpy",
          amount: 15_000,
          refunded: 7_500,
          currency: "jpy",
          customer: "cus_jpy",
        }),
        now,
      ),
      now,
    );
    expect(refundOutcome).toMatchObject({ result: "reversed", amount: -984 });

    // 3. EUR payment on a FLAT $25 USD program -> settles to USD so it earns $25.00 USD instead of currency_mismatch!
    const [p2Code] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, flatPartnerId));
    const active2 = await findActiveCode(db, p2Code?.code ?? "");
    const click2 = await recordClick(db, {
      code: active2!,
      source: "snippet",
      landingUrl: "https://fx.example.com/flat",
      userAgent: "Mozilla/5.0 Chrome/130",
      ip: "203.0.113.11",
      authSecret: SECRET,
    });
    gateway.customerMetadata.set("cus_eur", referralMetadata(click2));
    gateway.invoicePaymentIntents.set("in_eur", "pi_eur");
    gateway.paymentSettlements.set("pi_eur", {
      chargeAmount: 8_000, // €80.00 EUR
      chargeCurrency: "eur",
      settledAmount: 8_640, // $86.40 USD
      settledCurrency: "usd",
      exchangeRate: 1.08,
    });

    const eurOutcome = await deliver(
      stripeEvent(
        "invoice.paid",
        invoicePaid({
          id: "in_eur",
          customer: "cus_eur",
          subscription: "sub_eur",
          amount: 8_000,
          currency: "eur",
          product: "prod_pro",
          paidAt: now,
          billingReason: "subscription_create",
        }),
        now,
      ),
      now,
    );
    expect(eurOutcome).toMatchObject({ result: "earned", amount: 2_500 });

    // 4. All balances across JPY & EUR payments are unified in USD, and the $100 minimum applies to both!
    const allBalances = await balances(db);
    expect(allBalances).toEqual([{ currency: "usd", pending: 984 + 2_500, approved: 0, paid: 0 }]);

    const afterHold = new Date(now.getTime() + 31 * 24 * 60 * 60 * 1000);
    await approveDueEntries(db, afterHold);
    const preview = await payoutPreview(db);
    expect(preview.ready).toHaveLength(0);
    expect(preview.belowMinimum).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ partnerId: percentPartnerId, currency: "usd", amount: 984 }),
        expect.objectContaining({ partnerId: flatPartnerId, currency: "usd", amount: 2_500 }),
      ]),
    );
  });
});
