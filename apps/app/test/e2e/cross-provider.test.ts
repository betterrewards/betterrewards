import { referralMetadata } from "@betterrewards/sdk";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type BillingProviderName,
  type CanonicalBillingEvent,
  recordAndApplyCanonicalEvent,
} from "~/server/billing/canonical";
import type { Database } from "~/server/db/index";
import { commissionEntries, referralCodes, referrals, users } from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { createPartner } from "~/server/services/partners";
import { createProgram } from "~/server/services/programs";
import { ingestStripeWebhook } from "~/server/billing/providers/stripe/ingest";
import { processStripeEvent } from "~/server/billing/providers/stripe/process";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import {
  chargeRefunded,
  FakeStripeGateway,
  paymentIntentSucceeded,
  signedRequest,
  stripe,
  stripeEvent,
  TEST_WEBHOOK_SECRET,
} from "../fixtures/stripe";
import { createTestDatabase, hasTestDatabase } from "../helpers/test-db";

const NOW = new Date("2026-06-01T12:00:00.000Z");

/**
 * RevenueCat reports Google Play and App Store purchases under the store's own order or
 * transaction id. With RevenueCat and the store's own integration both connected, the same
 * payment arrives twice: it must earn once, and a refund through either must reverse it.
 */
describe.skipIf(!hasTestDatabase)("one store payment through two integrations", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let clickId = "";
  let seq = 0;
  const jobs: JobSender = { send: async () => "job" };

  const apply = (event: CanonicalBillingEvent) =>
    recordAndApplyCanonicalEvent({ db, jobs, authSecret: "x".repeat(32), event, now: NOW });

  const paid = (
    provider: BillingProviderName,
    paymentKey: string,
    customerKey: string,
    extra: {
      candidateCustomerKeys?: readonly string[];
      attribution?: { clickId?: string | null };
    } = {},
  ): CanonicalBillingEvent => ({
    kind: "transaction.succeeded",
    provider,
    eventId: `evt_${provider}_${++seq}`,
    eventType: "PURCHASE",
    environment: "Sandbox",
    transactionId: paymentKey,
    originalTransactionId: customerKey,
    customerKey,
    candidateCustomerKeys: extra.candidateCustomerKeys ?? [customerKey],
    paymentKey,
    productId: "pro_monthly",
    amountMinor: 1_000,
    currency: "usd",
    occurredAt: NOW,
    attribution: extra.attribution ?? { clickId },
  });

  const refunded = (provider: BillingProviderName, paymentKey: string): CanonicalBillingEvent => ({
    kind: "transaction.refunded",
    provider,
    eventId: `evt_${provider}_${++seq}`,
    eventType: "REFUND",
    environment: "Sandbox",
    paymentKey,
    reason: `${provider}_refund`,
  });

  const earningsOf = async (...keys: string[]) =>
    (await db.select().from(commissionEntries))
      .filter((row) => row.kind === "earning" && keys.includes(row.paymentKey ?? ""))
      .map((row) => `${row.paymentKey} ${row.amount} ${row.state}`)
      .toSorted();

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db.insert(users).values({ id: "usr_owner", email: "owner@example.com", role: "owner" });
    const programId = await createProgram(
      db,
      null,
      {
        name: "App",
        destinationUrl: "https://app.example.com/",
        rate: { type: "percent", bps: 3000 },
        duration: { kind: "lifetime" },
        holdDays: 30,
        attributionWindowDays: 30,
        discount: null,
        eligibleStripeProductIds: [],
      },
      "usr_owner",
    );
    const partnerId = await createPartner(
      db,
      null,
      { name: "Twin Paths", email: "twin@example.com", programId, externalId: null, approve: true },
      "usr_owner",
    );
    const [code] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    clickId = await recordClick(db, {
      code: (await findActiveCode(db, code?.code ?? ""))!,
      source: "snippet",
      landingUrl: "https://app.example.com/?via=twinpaths",
      userAgent: "Mozilla/5.0",
      ip: "203.0.113.11",
      authSecret: "x".repeat(32),
    });
  });

  afterAll(async () => {
    await drop?.();
  });

  it("Google Play first: RevenueCat's report of the same order earns nothing more", async () => {
    expect(await apply(paid("google_play", "gplay:GPA.1111-0001", "gplay:tok_a"))).toMatchObject({
      outcome: { result: "earned", amount: 300 },
    });
    expect(await apply(paid("revenuecat", "rc:GPA.1111-0001", "rc:orig_a"))).toMatchObject({
      outcome: { result: "skipped", reason: "earned_through_another_integration" },
    });
    expect(await earningsOf("gplay:GPA.1111-0001", "rc:GPA.1111-0001")).toEqual([
      "gplay:GPA.1111-0001 300 pending",
    ]);
  });

  it("RevenueCat first: Google Play's report of the same order earns nothing more", async () => {
    await apply(paid("revenuecat", "rc:GPA.2222-0001", "rc:orig_b"));
    expect(await apply(paid("google_play", "gplay:GPA.2222-0001", "gplay:tok_b"))).toMatchObject({
      outcome: { result: "skipped", reason: "earned_through_another_integration" },
    });
    expect(await earningsOf("gplay:GPA.2222-0001", "rc:GPA.2222-0001")).toEqual([
      "rc:GPA.2222-0001 300 pending",
    ]);
  });

  it("a refund through either integration reverses the one commission", async () => {
    await apply(paid("google_play", "gplay:GPA.3333-0001", "gplay:tok_c"));
    expect(await apply(refunded("revenuecat", "rc:GPA.3333-0001"))).toMatchObject({
      outcome: { result: "voided" },
    });
    expect(await earningsOf("gplay:GPA.3333-0001")).toEqual(["gplay:GPA.3333-0001 300 void"]);
    // The store's own refund notice finds it already void.
    expect(await apply(refunded("google_play", "gplay:GPA.3333-0001"))).toMatchObject({
      outcome: { result: "skipped", reason: "already_void" },
    });
  });

  it("a refund that came through one integration first applies when the other reports the payment", async () => {
    expect(await apply(refunded("google_play", "gplay:GPA.4444-0001"))).toMatchObject({
      outcome: { result: "skipped", reason: "no_earning_for_payment" },
    });
    expect(await apply(paid("revenuecat", "rc:GPA.4444-0001", "rc:orig_d"))).toMatchObject({
      outcome: { result: "earned", refunded: { result: "voided" } },
    });
    expect(await earningsOf("rc:GPA.4444-0001")).toEqual(["rc:GPA.4444-0001 300 void"]);
  });

  it("App Store purchases are matched the same way", async () => {
    await apply(paid("apple_iap", "apple:2000000123456789", "apple:orig_e"));
    expect(await apply(paid("revenuecat", "rc:2000000123456789", "rc:orig_e"))).toMatchObject({
      outcome: { result: "skipped", reason: "earned_through_another_integration" },
    });
  });

  it("payments of other kinds never match", async () => {
    // A RevenueCat Web Billing transaction and a Stripe-like key share no store id.
    expect(await apply(paid("revenuecat", "rc:txRcb_web_0001", "rc:orig_f"))).toMatchObject({
      outcome: { result: "earned" },
    });
  });

  it("Stripe first vs RevenueCat STRIPE store (rc:pi_*) earns once, and RevenueCat first blocks Stripe duplicate while honoring Stripe refund", async () => {
    const gateway = new FakeStripeGateway();
    const sent: string[] = [];
    const stripeJobs: JobSender = {
      send: async (_name, data) => {
        sent.push((data as { eventId: string }).eventId);
        return "job";
      },
    };
    const deliverStripe = async (event: ReturnType<typeof stripeEvent>) => {
      const res = await ingestStripeWebhook({
        request: signedRequest(event),
        stripe,
        webhookSecret: TEST_WEBHOOK_SECRET,
        db,
        jobs: stripeJobs,
      });
      expect(res.status).toBe(200);
      return processStripeEvent({ db, gateway, now: () => NOW }, sent.at(-1)!);
    };

    // 1. Stripe earns pi_twin_1 -> RevenueCat rc:pi_twin_1 skips
    expect(
      await deliverStripe(
        stripeEvent(
          "payment_intent.succeeded",
          paymentIntentSucceeded({
            id: "pi_twin_1",
            amount: 1_000,
            customer: "cus_twin_1",
            metadata: referralMetadata(clickId),
            createdAt: NOW,
          }),
          NOW,
        ),
      ),
    ).toMatchObject({ result: "earned", amount: 300 });
    expect(await apply(paid("revenuecat", "rc:pi_twin_1", "rc:orig_twin_1"))).toMatchObject({
      outcome: { result: "skipped", reason: "earned_through_another_integration" },
    });

    // 2. RevenueCat earns rc:pi_twin_2 -> Stripe pi_twin_2 skips, and Stripe refund reverses rc:pi_twin_2
    expect(await apply(paid("revenuecat", "rc:pi_twin_2", "rc:orig_twin_2"))).toMatchObject({
      outcome: { result: "earned", amount: 300 },
    });
    expect(
      await deliverStripe(
        stripeEvent(
          "payment_intent.succeeded",
          paymentIntentSucceeded({
            id: "pi_twin_2",
            amount: 1_000,
            customer: "cus_twin_2",
            metadata: referralMetadata(clickId),
            createdAt: NOW,
          }),
          NOW,
        ),
      ),
    ).toMatchObject({ result: "skipped", reason: "earned_through_another_integration" });
    expect(
      await deliverStripe(
        stripeEvent(
          "charge.refunded",
          chargeRefunded({
            id: "ch_twin_2",
            paymentIntent: "pi_twin_2",
            amount: 1_000,
            refunded: 1_000,
            customer: "cus_twin_2",
          }),
          NOW,
        ),
      ),
    ).toMatchObject({ result: "reversed", amount: -300 });
  });

  it("Apple IAP and RevenueCat APP_STORE share the same referral across initial purchase and renewal", async () => {
    expect(
      await apply(
        paid("apple_iap", "apple:2000000888000001", "apple:2000000888000001", {
          candidateCustomerKeys: ["apple:2000000888000001", "rc:2000000888000001"],
        }),
      ),
    ).toMatchObject({ outcome: { result: "earned", amount: 300, decision: "new_click" } });

    // Renewal arrives via RevenueCat without attribution signal -> resolves existing Apple referral!
    expect(
      await apply(
        paid("revenuecat", "rc:2000000888000002", "rc:2000000888000001", {
          candidateCustomerKeys: ["rc:2000000888000001", "apple:2000000888000001"],
          attribution: {},
        }),
      ),
    ).toMatchObject({ outcome: { result: "earned", amount: 300, decision: "existing" } });

    const matching = await db
      .select()
      .from(referrals)
      .where(eq(referrals.stripeCustomerId, "apple:2000000888000001"));
    expect(matching).toHaveLength(1);
  });
});
