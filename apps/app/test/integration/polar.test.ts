import { CLICK_ENV } from "../helpers/clicks";
import { createHmac } from "node:crypto";
import { CLICK_METADATA_KEY } from "@betterrewards/core";
import {
  POLAR_WEBHOOK_EVENTS,
  type PolarOrder,
  type PolarSubscription,
} from "@betterrewards/polar";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { importPolarCatalog } from "~/server/billing/providers/polar/catalog";
import { polarCredentials } from "~/server/billing/providers/polar/config";
import { polarConnector } from "~/server/billing/providers/polar/connector";
import type { PolarEnv } from "~/server/billing/providers/polar/env";
import { decodeCouponTemplate } from "~/server/billing/web/coupons";
import type { Database } from "~/server/db/index";
import {
  billingEvents,
  programs,
  promotionCodes,
  referralCodes,
  referrals,
  settings,
  webProducts,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { approveDue } from "~/server/services/ledger";
import { isCodeAvailable } from "~/server/services/codes";
import { createPartner, mapPromotionCode, syncPromotionCode } from "~/server/services/partners";
import { installCheckClickId } from "~/server/services/install";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import type { ProgramInput } from "~/server/services/programs";
import { createFakePolarApi } from "../fixtures/polar-api";
import {
  POLAR_LEGACY_WEBHOOK_SECRET,
  POLAR_NOW,
  POLAR_WEBHOOK_SECRET,
  polarCustomer,
  polarDispute,
  polarDiscountPayload,
  polarEndpointPayload,
  polarOrder,
  polarProductPayload,
  polarRefund,
  polarSubscription,
  polarWebhook,
} from "../fixtures/polar";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { ledgerOf, type LedgerRow } from "../helpers/ledger";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";
import { postWebBillingWebhook, standardWebhookSigner } from "../helpers/web-billing";

const AUTH_SECRET = "p".repeat(32);
const ENV: PolarEnv = {
  AUTH_SECRET,
  POLAR_ACCESS_TOKEN: undefined,
  POLAR_WEBHOOK_SECRET: undefined,
};
const JOBS: JobSender = { send: async () => "job" };
const APP_URL = "https://rewards.example.com";
const SETUP_DEPS = { appUrl: APP_URL, canEdit: true, jobs: JOBS };

let seq = 0;
const nextId = (prefix: string) => `${prefix}_${++seq}`;

const compareText = (a: string, b: string) => a.localeCompare(b);

const ledgerText = (row: LedgerRow) =>
  `${row.kind} ${row.amount} ${row.state}${row.voidReason ? ` ${row.voidReason}` : ""}`;

async function ledgerFor(partnerId: string): Promise<string[]> {
  const rows = await ledgerOf(db, { partnerId });
  return rows.map(ledgerText).toSorted(compareText);
}

let db: Database;
let drop: () => Promise<void>;

async function savePolarCredentials(
  input: {
    secret?: string;
    apiKey?: string;
    mode?: "sandbox" | "live";
  } = {},
): Promise<void> {
  await polarCredentials.save(db, ENV, {
    apiKey: input.apiKey ?? "polar_oat_test",
    webhookSecret: input.secret ?? POLAR_WEBHOOK_SECRET,
    mode: input.mode ?? "sandbox",
    config: { keyVerified: true, webhookConfigured: true, webhookEndpointId: "ep_test" },
    actorUserId: "usr_owner",
  });
}

async function legacyPolarSigner(input: {
  body: string;
  secret: string;
  webhookId: string;
  timestamp: number;
}): Promise<Record<string, string>> {
  return {
    "webhook-id": input.webhookId,
    "webhook-timestamp": String(input.timestamp),
    "webhook-signature": `v1,${createHmac("sha256", Buffer.from(input.secret, "utf8"))
      .update(`${input.webhookId}.${input.timestamp}.${input.body}`)
      .digest("base64")}`,
  };
}

async function postPolar(
  body: Record<string, unknown> | string,
  options: {
    webhookId?: string;
    secret?: string;
    now?: Date;
    signer?: (input: {
      body: string;
      secret: string;
      webhookId: string;
      timestamp: number;
    }) => Record<string, string> | Promise<Record<string, string>>;
  } = {},
) {
  const webhookId = options.webhookId ?? nextId("evt");
  const response = await postWebBillingWebhook({
    provider: "polar",
    body,
    secret: options.secret ?? POLAR_WEBHOOK_SECRET,
    db,
    env: ENV,
    jobs: JOBS,
    webhookId,
    now: options.now,
    signer: options.signer,
  });
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const outcomes = Array.isArray(json?.outcomes)
    ? (json.outcomes as Array<Record<string, unknown>>)
    : [];
  return { response, json, outcome: outcomes[0] ?? null, webhookId };
}

async function deliver(
  type: string,
  data: unknown,
  options: Parameters<typeof postPolar>[1] & { eventTimestamp?: Date } = {},
) {
  return postPolar(polarWebhook(type, data, options.eventTimestamp ?? POLAR_NOW), options);
}

async function makeProgram(overrides: Partial<ProgramInput> = {}): Promise<string> {
  return createProgramForTest(db, {
    name: `Polar Program ${++seq}`,
    destinationUrl: "https://saas.example.com/",
    webProductIds: [],
    holdDays: 30,
    ...overrides,
  });
}

async function addPartner(programId: string, name: string, email: string) {
  const partnerId = await createPartnerForTest(db, programId, { name, email });
  const [code] = await db
    .select({ code: referralCodes.code })
    .from(referralCodes)
    .where(eq(referralCodes.partnerId, partnerId));
  const activeCode = await findActiveCode(db, code?.code ?? "");
  if (!activeCode) throw new Error("partner has no active referral code");
  const clickId = await recordClick(
    { db, env: CLICK_ENV },
    {
      code: activeCode,
      source: "snippet",
      landingUrl: `https://saas.example.com/?via=${code?.code ?? ""}`,
      userAgent: "Mozilla/5.0",
    },
  );
  return { partnerId, code: code?.code ?? "", clickId };
}

async function referred(
  input: {
    program?: Partial<ProgramInput>;
    name?: string;
    email?: string;
  } = {},
) {
  const n = ++seq;
  const programId = await makeProgram(input.program);
  const partner = await addPartner(
    programId,
    input.name ?? `Polar Partner ${n}`,
    input.email ?? `polar${n}@example.com`,
  );
  return { programId, ...partner };
}

function orderFor(clickId: string | null, overrides: Partial<PolarOrder> = {}): PolarOrder {
  const customerId = overrides.customer_id ?? nextId("cus");
  const id = overrides.id ?? nextId("ord");
  return polarOrder({
    id,
    customer_id: customerId,
    metadata: clickId ? { [CLICK_METADATA_KEY]: clickId } : {},
    ...overrides,
    customer: polarCustomer({
      id: customerId,
      email: "buyer@example.com",
      ...overrides.customer,
    }),
  });
}

function subscriptionFor(
  customerId: string,
  overrides: Partial<PolarSubscription> = {},
): PolarSubscription {
  return polarSubscription({
    id: overrides.id ?? nextId("sub"),
    customer_id: customerId,
    ...overrides,
    customer: polarCustomer({
      id: customerId,
      email: "buyer@example.com",
      ...overrides.customer,
    }),
  });
}

describe("Polar billing end-to-end", () => {
  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });

  beforeEach(async () => {
    await resetTestDatabase(db);
    await seedUser(db);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await drop?.();
  });

  it("1. click attribution on a one-time payment", async () => {
    await savePolarCredentials();
    const { partnerId, clickId } = await referred();
    const order = orderFor(clickId, {
      product_id: "prod_polar_pro",
      subtotal_amount: 5000,
      billing_reason: "purchase",
    });
    const result = await deliver("order.paid", order);
    expect(result.response.status).toBe(200);
    expect(result.outcome).toMatchObject({ result: "earned", amount: 1000, currency: "usd" });
    expect(await ledgerFor(partnerId)).toEqual(["earning 1000 pending"]);
    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, `polar:${order.customer_id}`));
    expect(referral).toMatchObject({ partnerId, clickId, source: "click" });
    const rows = await ledgerOf(db, { partnerId });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.paymentKey).toBe(`polar:${order.id}`);
  });

  it("1b. a Checkout Link's reference_id carries the click; someone else's reference is not one", async () => {
    await savePolarCredentials();
    const { partnerId, clickId } = await referred();
    const fromLink = orderFor(null, {
      product_id: "prod_polar_pro",
      subtotal_amount: 5000,
      billing_reason: "purchase",
      metadata: { reference_id: clickId },
    });
    const result = await deliver("order.paid", fromLink);
    expect(result.outcome).toMatchObject({ result: "earned", amount: 1000 });
    expect(await ledgerFor(partnerId)).toEqual(["earning 1000 pending"]);

    const ownReference = orderFor(null, {
      product_id: "prod_polar_pro",
      subtotal_amount: 5000,
      billing_reason: "purchase",
      metadata: { reference_id: "order_42" },
    });
    expect((await deliver("order.paid", ownReference)).outcome).not.toMatchObject({
      result: "earned",
    });
    expect(await ledgerFor(partnerId)).toEqual(["earning 1000 pending"]);
  });

  it("2. subscription first payment earns and renewals keep earning without a click", async () => {
    await savePolarCredentials();
    const { partnerId, clickId } = await referred();
    const customerId = nextId("cus");
    const subscription = subscriptionFor(customerId, { id: nextId("sub") });
    const firstOrder = orderFor(clickId, {
      id: nextId("ord"),
      customer_id: customerId,
      product_id: "prod_polar_sub",
      subtotal_amount: 5000,
      billing_reason: "subscription_create",
      subscription_id: subscription.id,
      subscription,
      metadata: { [CLICK_METADATA_KEY]: clickId },
    });
    const first = await deliver("order.paid", firstOrder);
    expect(first.outcome).toMatchObject({ result: "earned", amount: 1000 });

    const renewalOrder = orderFor(null, {
      id: nextId("ord"),
      customer_id: customerId,
      product_id: "prod_polar_sub",
      subtotal_amount: 5000,
      billing_reason: "subscription_cycle",
      subscription_id: subscription.id,
      subscription,
      metadata: {},
      customer: polarCustomer({ id: customerId, email: "buyer@example.com", metadata: {} }),
    });
    const renewal = await deliver("order.paid", renewalOrder);
    expect(renewal.outcome).toMatchObject({ result: "earned", amount: 1000 });
    expect(await ledgerFor(partnerId)).toEqual(["earning 1000 pending", "earning 1000 pending"]);
    const rows = await ledgerOf(db, { partnerId });
    expect(rows.map((row) => row.paymentKey ?? "").toSorted(compareText)).toEqual(
      [`polar:${firstOrder.id}`, `polar:${renewalOrder.id}`].toSorted(compareText),
    );
  });

  it("3. promotion code attribution: the code beats a different click", async () => {
    await savePolarCredentials();
    const programId = await makeProgram();
    const clickPartner = await addPartner(programId, "Click Partner", "click@example.com");
    const codePartner = await addPartner(programId, "Code Partner", "code@example.com");
    await db.insert(promotionCodes).values({
      id: nextId("prc"),
      partnerId: codePartner.partnerId,
      programId,
      code: "CODE20",
      externalId: "disc_promo_code",
      couponId: "brc1_mock",
      origin: "mapped",
      active: true,
    });
    const order = orderFor(clickPartner.clickId, {
      discount_id: "disc_promo_code",
      discount_amount: 1000,
      subtotal_amount: 5000,
      net_amount: 4000,
      total_amount: 4000,
      metadata: { [CLICK_METADATA_KEY]: clickPartner.clickId },
    });
    const result = await deliver("order.paid", order);
    expect(result.outcome).toMatchObject({ result: "earned", amount: 800 });
    expect(await ledgerFor(codePartner.partnerId)).toEqual(["earning 800 pending"]);
    expect(await ledgerFor(clickPartner.partnerId)).toEqual([]);
  });

  it("4. self-referral with the partner's own email earns nothing", async () => {
    await savePolarCredentials();
    const { partnerId, clickId } = await referred({ email: "self-partner@example.com" });
    const order = orderFor(clickId, {
      customer: polarCustomer({ id: "cus_self", email: "self-partner@example.com" }),
    });
    const result = await deliver("order.paid", order);
    expect(result.outcome).toMatchObject({ result: "unattributed", reason: "self_referral" });
    expect(await ledgerFor(partnerId)).toEqual([]);
  });

  it("5. commission durations: first payment only, N months, and lifetime on renewals", async () => {
    await savePolarCredentials();
    const now = new Date();
    const run = async (
      label: string,
      duration: ProgramInput["duration"],
      renewals: Array<{ id: string; offsetMonths: number; expected: string }>,
    ) => {
      const { partnerId, clickId } = await referred({
        name: `Duration ${label} ${++seq}`,
        email: `${label}${seq}@example.com`,
        program: { duration, holdDays: 30 },
      });
      const customerId = nextId("cus");
      const subscription = subscriptionFor(customerId, {
        started_at: new Date(now.getTime() - 1000).toISOString(),
        created_at: new Date(now.getTime() - 1000).toISOString(),
      });
      const firstDate = now;
      const first = await deliver(
        "order.paid",
        orderFor(clickId, {
          id: nextId("ord"),
          customer_id: customerId,
          billing_reason: "subscription_create",
          subscription_id: subscription.id,
          subscription,
          metadata: { [CLICK_METADATA_KEY]: clickId },
        }),
        { eventTimestamp: firstDate },
      );
      expect(first.outcome).toMatchObject({ result: "earned", amount: 1000 });
      for (const renewal of renewals) {
        const at = new Date(now);
        at.setUTCMonth(at.getUTCMonth() + renewal.offsetMonths);
        const result = await deliver(
          "order.paid",
          orderFor(null, {
            id: renewal.id,
            customer_id: customerId,
            billing_reason: "subscription_cycle",
            subscription_id: subscription.id,
            subscription,
            metadata: {},
            customer: polarCustomer({ id: customerId, email: "buyer@example.com", metadata: {} }),
          }),
          { eventTimestamp: at },
        );
        expect(result.outcome, `${label} ${renewal.offsetMonths}mo`).toMatchObject({
          result: renewal.expected,
        });
      }
      return { partnerId, ledger: await ledgerFor(partnerId) };
    };

    const firstOnly = await run("first", { kind: "first_payment" }, [
      { id: nextId("ord"), offsetMonths: 1, expected: "skipped" },
    ]);
    expect(firstOnly.ledger).toEqual(["earning 1000 pending"]);
    const fixed = await run("fixed", { kind: "fixed_months", months: 2 }, [
      { id: nextId("ord"), offsetMonths: 1, expected: "earned" },
      { id: nextId("ord"), offsetMonths: 3, expected: "skipped" },
    ]);
    expect(fixed.ledger).toEqual(["earning 1000 pending", "earning 1000 pending"]);
    const lifetime = await run("life", { kind: "lifetime" }, [
      { id: nextId("ord"), offsetMonths: 1, expected: "earned" },
      { id: nextId("ord"), offsetMonths: 6, expected: "earned" },
    ]);
    expect(lifetime.ledger).toHaveLength(3);
  });

  it("6. free trial: a $0 payment locks the referral and earns nothing, the first paid payment earns", async () => {
    await savePolarCredentials();
    const { partnerId, clickId } = await referred();
    const customerId = nextId("cus");
    const subscription = subscriptionFor(customerId, {
      status: "trialing",
      trial_start: POLAR_NOW.toISOString(),
      trial_end: new Date(POLAR_NOW.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      current_period_end: new Date(POLAR_NOW.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const trialOrder = orderFor(clickId, {
      customer_id: customerId,
      product_id: "prod_polar_sub",
      billing_reason: "subscription_create",
      subscription_id: subscription.id,
      subscription,
      subtotal_amount: 0,
      discount_amount: 0,
      net_amount: 0,
      tax_amount: 0,
      total_amount: 0,
      metadata: { [CLICK_METADATA_KEY]: clickId },
    });
    const trial = await deliver("order.paid", trialOrder);
    expect(trial.outcome).toMatchObject({ result: "skipped", reason: "nothing_paid" });
    expect(trial.outcome?.referralId).toBeTruthy();
    expect(await ledgerFor(partnerId)).toEqual([]);

    const paid = await deliver(
      "order.paid",
      orderFor(null, {
        id: nextId("ord"),
        customer_id: customerId,
        product_id: "prod_polar_sub",
        billing_reason: "subscription_cycle",
        subscription_id: subscription.id,
        subscription: { ...subscription, status: "active" },
        subtotal_amount: 5000,
        metadata: {},
        customer: polarCustomer({ id: customerId, email: "buyer@example.com", metadata: {} }),
      }),
    );
    expect(paid.outcome).toMatchObject({ result: "earned", amount: 1000 });
    expect(await ledgerFor(partnerId)).toEqual(["earning 1000 pending"]);
  });

  it("7. plan change keeps the referral and earns on the charged amount", async () => {
    await savePolarCredentials();
    const { partnerId, clickId } = await referred();
    const customerId = nextId("cus");
    const subscription = subscriptionFor(customerId, { product_id: "prod_basic" });
    const first = await deliver(
      "order.paid",
      orderFor(clickId, {
        id: nextId("ord"),
        customer_id: customerId,
        product_id: "prod_basic",
        billing_reason: "subscription_create",
        subscription_id: subscription.id,
        subscription,
        subtotal_amount: 5000,
        metadata: { [CLICK_METADATA_KEY]: clickId },
      }),
    );
    expect(first.outcome).toMatchObject({ result: "earned", amount: 1000 });

    const upgraded = subscriptionFor(customerId, {
      id: subscription.id,
      product_id: "prod_pro",
      started_at: subscription.started_at,
      created_at: subscription.created_at,
    });
    const update = await deliver("subscription.updated", {
      ...upgraded,
      metadata: subscription.metadata,
    });
    expect(update.outcome).toMatchObject({ result: "product_changed" });

    // The upgrade order has a proration credit line (-2000) and the new plan charge (+3000):
    // the commission is 20% of what was actually charged (1000), not of the full new price.
    const upgradeOrder = orderFor(null, {
      id: nextId("ord"),
      customer_id: customerId,
      product_id: "prod_pro",
      billing_reason: "subscription_update",
      subscription_id: subscription.id,
      subscription: upgraded,
      subtotal_amount: 1000,
      net_amount: 1000,
      total_amount: 1000,
      tax_amount: 0,
      metadata: {},
      customer: polarCustomer({ id: customerId, email: "buyer@example.com", metadata: {} }),
      items: [
        {
          id: "credit",
          label: "Unused time credit",
          amount: -2000,
          tax_amount: 0,
          proration: true,
          product_price_id: null,
        },
        {
          id: "charge",
          label: "Pro plan",
          amount: 3000,
          tax_amount: 0,
          proration: true,
          product_price_id: "price_pro",
        },
      ],
    });
    const charged = await deliver("order.paid", upgradeOrder);
    expect(charged.outcome).toMatchObject({ result: "earned", amount: 200 });
    expect(await ledgerFor(partnerId)).toEqual(["earning 1000 pending", "earning 200 pending"]);
    const [referral] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    expect(referral).toBeTruthy();
  });

  it("8. a full refund before approval reverses; after approval nothing changes (Q4)", async () => {
    await savePolarCredentials();
    const before = await referred({ program: { holdDays: 7 } });
    const order = orderFor(before.clickId);
    expect((await deliver("order.paid", order)).outcome).toMatchObject({
      result: "earned",
      amount: 1000,
    });
    const refund = await deliver(
      "refund.created",
      polarRefund({ id: "ref_before", order_id: order.id, amount: 5000, status: "succeeded" }),
    );
    expect(refund.outcome).toMatchObject({ result: "voided" });
    expect(await ledgerFor(before.partnerId)).toEqual(["earning 1000 void refund"]);

    const after = await referred({
      name: `After Approval ${++seq}`,
      program: { holdDays: 0 },
    });
    const paidOrder = orderFor(after.clickId);
    expect((await deliver("order.paid", paidOrder)).outcome).toMatchObject({
      result: "earned",
      amount: 1000,
    });
    await approveDue(db, new Date(Date.now() + 60_000));
    const late = await deliver(
      "refund.created",
      polarRefund({
        id: "ref_after",
        order_id: paidOrder.id,
        amount: 5000,
        status: "succeeded",
      }),
    );
    expect(late.outcome).toMatchObject({ result: "skipped", reason: "frozen_after_approval" });
    expect(await ledgerFor(after.partnerId)).toEqual(["earning 1000 approved"]);
  });

  it("9. partial refunds reverse their share and two partial refunds add up", async () => {
    await savePolarCredentials();
    const { partnerId, clickId } = await referred();
    const order = orderFor(clickId, { subtotal_amount: 5000 });
    expect((await deliver("order.paid", order)).outcome).toMatchObject({
      result: "earned",
      amount: 1000,
    });
    const first = await deliver(
      "refund.created",
      polarRefund({
        id: "ref_part_1",
        order_id: order.id,
        amount: 1000,
        tax_amount: 200,
        status: "succeeded",
      }),
    );
    expect(first.outcome).toMatchObject({ result: "reversed", amount: -200 });
    const second = await deliver(
      "refund.created",
      polarRefund({
        id: "ref_part_2",
        order_id: order.id,
        amount: 1500,
        tax_amount: 300,
        status: "succeeded",
      }),
    );
    expect(second.outcome).toMatchObject({ result: "reversed", amount: -300 });
    expect(await ledgerFor(partnerId)).toEqual([
      "earning 1000 pending",
      "reversal -200 pending",
      "reversal -300 pending",
    ]);
  });

  it("10. a refund delivered before its payment is applied once the payment arrives", async () => {
    await savePolarCredentials();
    const { partnerId, clickId } = await referred();
    const orderId = nextId("ord");
    const early = await deliver(
      "refund.created",
      polarRefund({ id: "ref_early", order_id: orderId, amount: 1000, status: "succeeded" }),
    );
    expect(early.outcome).toMatchObject({ result: "skipped", reason: "no_earning_for_payment" });
    expect(await ledgerFor(partnerId)).toEqual([]);

    const paid = await deliver(
      "order.paid",
      orderFor(clickId, { id: orderId, subtotal_amount: 5000 }),
    );
    expect(paid.outcome).toMatchObject({
      result: "earned",
      amount: 1000,
      refunded: { result: "reversed", amount: -200 },
    });
    expect(await ledgerFor(partnerId)).toEqual(["earning 1000 pending", "reversal -200 pending"]);
  });

  it("11. disputes reverse when opened, a won dispute restores only its share, a lost one stays", async () => {
    await savePolarCredentials();
    {
      // A won partial dispute alongside a refund: only the dispute's reversal is restored.
      const won = await referred({ name: `Dispute Won ${++seq}` });
      const order = orderFor(won.clickId, { subtotal_amount: 5000 });
      expect((await deliver("order.paid", order)).outcome).toMatchObject({
        result: "earned",
        amount: 1000,
      });
      expect(
        (
          await deliver(
            "refund.created",
            polarRefund({ id: "ref_won_refund", order_id: order.id, amount: 1000 }),
          )
        ).outcome,
      ).toMatchObject({ result: "reversed", amount: -200 });
      const disputeId = "dp_won";
      const opened = await deliver(
        "dispute.created",
        polarDispute({
          id: disputeId,
          order_id: order.id,
          amount: 2000,
          tax_amount: 320,
          status: "needs_response",
        }),
      );
      expect(opened.outcome).toMatchObject({ result: "reversed" });
      // Under review is the same open dispute, not a new reversal.
      const review = await deliver(
        "dispute.updated",
        polarDispute({ id: disputeId, order_id: order.id, amount: 2000, status: "under_review" }),
      );
      expect(review.outcome).toMatchObject({ result: "skipped", reason: "already_reversed" });
      expect(await ledgerFor(won.partnerId)).toEqual([
        "earning 1000 pending",
        "reversal -200 pending",
        "reversal -200 pending",
      ]);

      const restored = await deliver(
        "dispute.updated",
        polarDispute({ id: disputeId, order_id: order.id, amount: 2000, status: "won" }),
      );
      expect(restored.outcome).toMatchObject({ result: "restored" });
      expect(await ledgerFor(won.partnerId)).toEqual([
        "earning 1000 pending",
        "reversal -200 pending",
        "reversal -200 void refund_reversed",
      ]);
      // Redelivery with a new event id restores nothing more.
      const again = await deliver(
        "dispute.updated",
        polarDispute({ id: disputeId, order_id: order.id, amount: 2000, status: "won" }),
      );
      expect(again.outcome).toMatchObject({ result: "skipped", reason: "nothing_to_restore" });
    }

    {
      // A lost dispute keeps the reversal, and the earning is never voided.
      const lost = await referred({ name: `Dispute Lost ${++seq}` });
      const order = orderFor(lost.clickId, { subtotal_amount: 5000 });
      await deliver("order.paid", order);
      const opened = await deliver(
        "dispute.created",
        polarDispute({ id: "dp_lost", order_id: order.id, amount: 5000, status: "needs_response" }),
      );
      expect(opened.outcome).toMatchObject({ result: "reversed", amount: -1000 });
      const closed = await deliver(
        "dispute.updated",
        polarDispute({ id: "dp_lost", order_id: order.id, amount: 5000, status: "lost" }),
      );
      expect(closed.outcome).toMatchObject({ result: "ignored", reason: "dispute_lost" });
      expect(await ledgerFor(lost.partnerId)).toEqual([
        "earning 1000 pending",
        "reversal -1000 pending",
      ]);
    }
  });

  it("12. a failed refund restores its reversal", async () => {
    await savePolarCredentials();
    const { partnerId, clickId } = await referred();
    const order = orderFor(clickId, { subtotal_amount: 5000 });
    expect((await deliver("order.paid", order)).outcome).toMatchObject({
      result: "earned",
      amount: 1000,
    });
    const pending = await deliver(
      "refund.created",
      polarRefund({ id: "ref_failing", order_id: order.id, amount: 2000, status: "pending" }),
    );
    expect(pending.outcome).toMatchObject({ result: "ignored", reason: "refund_pending" });
    expect(await ledgerFor(partnerId)).toEqual(["earning 1000 pending"]);

    const succeeded = await deliver(
      "refund.updated",
      polarRefund({ id: "ref_failing", order_id: order.id, amount: 2000, status: "succeeded" }),
    );
    expect(succeeded.outcome).toMatchObject({ result: "reversed", amount: -400 });
    const failed = await deliver(
      "refund.updated",
      polarRefund({ id: "ref_failing", order_id: order.id, amount: 2000, status: "failed" }),
    );
    expect(failed.outcome).toMatchObject({ result: "restored" });
    expect(await ledgerFor(partnerId)).toEqual([
      "earning 1000 pending",
      "reversal -400 void refund_reversed",
    ]);

    // Canceled refunds restore the same way; a failed refund that never succeeded is a no-op.
    const never = await deliver(
      "refund.updated",
      polarRefund({ id: "ref_never", order_id: order.id, amount: 500, status: "canceled" }),
    );
    expect(never.outcome).toMatchObject({ result: "skipped", reason: "nothing_to_restore" });
  });

  it("13. revocation ends the referral; a later subscription follows attribution rules", async () => {
    await savePolarCredentials();
    const programId = await makeProgram();
    const firstPartner = await addPartner(programId, "First Partner", "first@example.com");
    const customerId = nextId("cus");
    const subscription = subscriptionFor(customerId, { id: nextId("sub") });
    expect(
      (
        await deliver(
          "order.paid",
          orderFor(firstPartner.clickId, {
            customer_id: customerId,
            billing_reason: "subscription_create",
            subscription_id: subscription.id,
            subscription,
            metadata: { [CLICK_METADATA_KEY]: firstPartner.clickId },
          }),
        )
      ).outcome,
    ).toMatchObject({ result: "earned", amount: 1000 });

    const revoked = await deliver("subscription.revoked", {
      ...subscription,
      status: "canceled",
      canceled_at: POLAR_NOW.toISOString(),
      ended_at: POLAR_NOW.toISOString(),
      cancel_at_period_end: false,
    });
    expect(revoked.outcome).toMatchObject({ result: "subscription_ended" });
    const [expired] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, `polar:${customerId}`));
    expect(expired).toMatchObject({ subscriptionStatus: "expired" });

    // A new click after expiry and a new subscription: the customer belongs to the new partner.
    const secondPartner = await addPartner(programId, "Second Partner", "second@example.com");
    const newSubscription = subscriptionFor(customerId, { id: nextId("sub") });
    const later = await deliver(
      "order.paid",
      orderFor(secondPartner.clickId, {
        id: nextId("ord"),
        customer_id: customerId,
        billing_reason: "subscription_create",
        subscription_id: newSubscription.id,
        subscription: newSubscription,
        metadata: { [CLICK_METADATA_KEY]: secondPartner.clickId },
      }),
      { eventTimestamp: new Date(POLAR_NOW.getTime() + 60_000) },
    );
    expect(later.outcome).toMatchObject({ result: "earned", amount: 1000 });
    expect(await ledgerFor(firstPartner.partnerId)).toEqual(["earning 1000 pending"]);
    expect(await ledgerFor(secondPartner.partnerId)).toEqual(["earning 1000 pending"]);
  });

  it("14. duplicate deliveries are no-ops and shuffled order reaches the same ledger", async () => {
    await savePolarCredentials();
    const { partnerId, clickId } = await referred();
    const order = orderFor(clickId, { subtotal_amount: 5000 });
    const first = await deliver("order.paid", order, { webhookId: "evt_dup_order" });
    expect(first.outcome).toMatchObject({ result: "earned", amount: 1000 });
    const duplicate = await deliver("order.paid", order, { webhookId: "evt_dup_order" });
    expect(duplicate.response.status).toBe(200);
    expect(duplicate.json).toMatchObject({ received: true, duplicate: true });
    expect(await ledgerFor(partnerId)).toEqual(["earning 1000 pending"]);

    // Order then refund vs refund then order reaches the same ledger.
    const refund = polarRefund({ id: "ref_shuffle", order_id: order.id, amount: 1000 });
    const normal = await deliver("refund.created", refund, { webhookId: "evt_shuffle_refund" });
    expect(normal.outcome).toMatchObject({ result: "reversed", amount: -200 });
    const normalLedger = await ledgerFor(partnerId);

    const shuffledClick = await referred({ name: `Shuffled ${++seq}` });
    const shuffledOrder = orderFor(shuffledClick.clickId, { subtotal_amount: 5000 });
    const earlyRefund = await deliver(
      "refund.created",
      polarRefund({ id: "ref_shuffle_early", order_id: shuffledOrder.id, amount: 1000 }),
    );
    expect(earlyRefund.outcome).toMatchObject({
      result: "skipped",
      reason: "no_earning_for_payment",
    });
    await deliver("order.paid", shuffledOrder);
    expect(await ledgerFor(shuffledClick.partnerId)).toEqual(normalLedger);
  });

  it("15. tax is excluded, discounts apply, and zero-decimal JPY stays in minor units", async () => {
    await savePolarCredentials();
    const usd = await referred({ name: `Tax USD ${++seq}` });
    const discounted = orderFor(usd.clickId, {
      subtotal_amount: 10_000,
      discount_amount: 2000,
      net_amount: 8000,
      tax_amount: 1600,
      total_amount: 9600,
      currency: "usd",
      items: [
        {
          id: "line_1",
          label: "Pro",
          amount: 10_000,
          tax_amount: 1600,
          product_price_id: "price_1",
        },
      ],
    });
    const result = await deliver("order.paid", discounted);
    // 20% of 8000 (after discount, before tax 1600), not of 9600 or 10,000.
    expect(result.outcome).toMatchObject({ result: "earned", amount: 1600, currency: "usd" });
    expect(await ledgerFor(usd.partnerId)).toEqual(["earning 1600 pending"]);

    const jpy = await referred({ name: `Tax JPY ${++seq}` });
    const yenOrder = orderFor(jpy.clickId, {
      subtotal_amount: 1000,
      net_amount: 1000,
      tax_amount: 0,
      total_amount: 1000,
      currency: "jpy",
      items: [
        {
          id: "line_jpy",
          label: "Pro",
          amount: 1000,
          tax_amount: 0,
          product_price_id: "price_jpy",
        },
      ],
    });
    const yen = await deliver("order.paid", yenOrder);
    expect(yen.outcome).toMatchObject({ result: "earned", amount: 200, currency: "jpy" });
    expect(await ledgerFor(jpy.partnerId)).toEqual(["earning 200 pending"]);
  });

  it("16. product eligibility: a program limited to some products earns only on them", async () => {
    await savePolarCredentials();
    const { partnerId, clickId } = await referred({
      program: { webProductIds: ["prod_eligible"] },
    });
    const customerId = nextId("cus");
    const eligible = await deliver(
      "order.paid",
      orderFor(clickId, {
        customer_id: customerId,
        product_id: "prod_eligible",
        subtotal_amount: 5000,
        items: [
          { id: "l1", label: "Eligible A", amount: 3000, tax_amount: 0, product_price_id: "p1" },
          { id: "l2", label: "Eligible B", amount: 2000, tax_amount: 0, product_price_id: "p2" },
        ],
      }),
    );
    expect(eligible.outcome).toMatchObject({ result: "earned", amount: 1000 });

    const ineligible = await deliver(
      "order.paid",
      orderFor(null, {
        id: nextId("ord"),
        customer_id: customerId,
        product_id: "prod_other",
        subtotal_amount: 5000,
        metadata: {},
        customer: polarCustomer({ id: customerId, email: "buyer@example.com", metadata: {} }),
      }),
    );
    expect(ineligible.outcome).toMatchObject({
      result: "skipped",
      reason: "no_commissionable_revenue",
    });
    expect(await ledgerFor(partnerId)).toEqual(["earning 1000 pending"]);
  });

  it("17. the install-check click credits nobody and records the attribution check", async () => {
    await savePolarCredentials();
    const { partnerId } = await referred();
    const testClick = installCheckClickId(AUTH_SECRET);
    const order = orderFor(testClick, { subtotal_amount: 5000 });
    const result = await deliver("order.paid", order);
    expect(result.outcome).toMatchObject({ result: "unattributed", reason: "install_check" });
    expect(await ledgerFor(partnerId)).toEqual([]);
    const [row] = await db.select().from(settings).where(eq(settings.id, 1));
    expect(row?.attributionVerifiedAt).toBeTruthy();
  });

  it("18. webhook security: bad signatures, stale timestamps, missing config and oversized bodies record nothing", async () => {
    const envelope = polarWebhook("order.paid", orderFor(null, { subtotal_amount: 1000 }));

    const unconfigured = await postPolar(envelope, { secret: POLAR_WEBHOOK_SECRET });
    expect(unconfigured.response.status).toBe(503);
    expect(await db.$count(billingEvents)).toBe(0);

    await savePolarCredentials();
    const wrongSecret = await postPolar(envelope, { secret: "whsec_wrong_secret" });
    expect(wrongSecret.response.status).toBe(400);
    expect(wrongSecret.json).toMatchObject({
      error: { code: "invalid_signature", message: "Signature verification failed" },
    });
    expect(JSON.stringify(wrongSecret.json)).not.toContain("whsec_wrong_secret");
    const missingHeaders = await postPolar(envelope, { signer: () => ({}) });
    expect(missingHeaders.response.status).toBe(400);
    const tampered = await postPolar(envelope, {
      signer: ({ body, secret, webhookId, timestamp }) =>
        standardWebhookSigner({ body: `${body}!`, secret, webhookId, timestamp }),
    });
    expect(tampered.response.status).toBe(400);
    const stale = await postPolar(envelope, {
      now: new Date(Date.now() - 10 * 60 * 1000),
    });
    expect(stale.response.status).toBe(400);
    const tooLarge = await postPolar("x".repeat(1024 * 1024 + 10));
    expect(tooLarge.response.status).toBe(413);
    expect(await db.$count(billingEvents)).toBe(0);

    // A legacy endpoint secret (UTF-8 bytes of the full whsec_ string) is accepted automatically.
    const legacy = await referred({ name: `Legacy ${++seq}` });
    await savePolarCredentials({ secret: POLAR_LEGACY_WEBHOOK_SECRET });
    const accepted = await deliver(
      "order.paid",
      orderFor(legacy.clickId, { subtotal_amount: 5000 }),
      { signer: legacyPolarSigner, secret: POLAR_LEGACY_WEBHOOK_SECRET },
    );
    expect(accepted.response.status).toBe(200);
    expect(accepted.outcome).toMatchObject({ result: "earned", amount: 1000 });
  });

  it("19. setup validates the key, manages or falls back to a manual endpoint, imports the catalog, and respects the environment", async () => {
    const token = "polar_oat_live_test";
    const webhookUrl = `${APP_URL}/api/webhooks/billing/polar`;
    const products = [
      polarProductPayload({
        id: "prod_polar_pro",
        name: "Polar Pro",
        prices: [
          {
            id: "price_polar_pro",
            amount_type: "fixed",
            price_amount: 2000,
            price_currency: "usd",
            is_archived: false,
            product_id: "prod_polar_pro",
          },
        ],
      }),
    ];
    const api = createFakePolarApi({ apiKey: token, mode: "live", products });
    vi.stubGlobal("fetch", api.fetch);
    const save = polarConnector.admin.save;
    if (!save) throw new Error("Polar connector has no save action");
    const deps = { ...SETUP_DEPS, db, env: ENV };

    // The token belongs to live while the form said sandbox; save detects and stores live.
    const saved = await save.run(deps, { apiKey: token, mode: "sandbox" }, "usr_owner");
    expect(saved).toMatchObject({ ok: true, mode: "live", webhook: "created" });
    const endpointCall = api.calls.find(
      (call) => call.method === "POST" && call.path === "/v1/webhooks/endpoints",
    );
    expect(endpointCall?.url).toContain("https://api.polar.sh/v1/webhooks/endpoints");
    expect(endpointCall?.body).toEqual({
      url: webhookUrl,
      format: "raw",
      api_version: "2026-10",
      events: [...POLAR_WEBHOOK_EVENTS],
      name: "betterrewards",
    });
    expect(api.endpoints).toHaveLength(1);

    const view = await polarConnector.admin.view(deps);
    expect(view).toMatchObject({
      connected: true,
      verified: true,
      mode: "live",
      source: "database",
      apiKeyConfigured: true,
      webhookSecretConfigured: true,
      webhookEndpointManaged: true,
      webhookUrl,
      requiredEvents: [...POLAR_WEBHOOK_EVENTS],
    });
    expect(view.catalog.map((product) => product.id)).toContain("prod_polar_pro");
    expect(JSON.stringify(view)).not.toContain(token);
    expect(await polarConnector.connection(db, ENV)).toEqual({
      connected: true,
      verified: true,
      mode: "live",
    });
    expect(await polarConnector.connection(db, null)).toEqual({
      connected: true,
      verified: true,
      mode: "live",
    });
    const imported = await importPolarCatalog({ db, env: ENV, fetch: api.fetch });
    expect(imported).toEqual({ products: 1, prices: 1 });
    const [webProduct] = await db
      .select()
      .from(webProducts)
      .where(and(eq(webProducts.id, "prod_polar_pro"), eq(webProducts.provider, "polar")));
    expect(webProduct).toBeTruthy();

    // Saving again reuses the endpoint and refreshes an endpoint that lost events or was disabled.
    const reused = await save.run(deps, { apiKey: token, mode: "live" }, "usr_owner");
    expect(reused).toMatchObject({ webhook: "reused" });
    expect(api.endpoints).toHaveLength(1);

    const apiExisting = createFakePolarApi({ apiKey: token, mode: "live", products });
    apiExisting.pushEndpoint(
      polarEndpointPayload({
        id: "ep_existing",
        url: webhookUrl,
        events: ["order.paid"],
        enabled: false,
        secret: "whsec_existing_secret",
      }),
    );
    vi.stubGlobal("fetch", apiExisting.fetch);
    const updated = await save.run(deps, { apiKey: token, mode: "live" }, "usr_owner");
    expect(updated).toMatchObject({ webhook: "reused" });
    const patchCall = apiExisting.calls.find((call) => call.method === "PATCH");
    expect(patchCall?.body).toEqual({
      url: webhookUrl,
      events: [...POLAR_WEBHOOK_EVENTS],
      enabled: true,
      format: "raw",
    });

    // A manual secret is accepted without calling the endpoints API.
    const apiManual = createFakePolarApi({ apiKey: token, mode: "live", products });
    vi.stubGlobal("fetch", apiManual.fetch);
    const manual = await save.run(
      deps,
      { apiKey: token, webhookSecret: "whsec_manual_secret", mode: "live" },
      "usr_owner",
    );
    expect(manual).toMatchObject({ webhook: "manual" });
    expect(apiManual.calls.some((call) => call.path.startsWith("/v1/webhooks"))).toBe(false);
    expect(await polarConnector.admin.view(deps)).toMatchObject({
      connected: true,
      webhookEndpointManaged: false,
      webhookSecretConfigured: true,
    });

    // When Polar refuses to create an endpoint and no manual secret was provided, save fails.
    const apiFail = createFakePolarApi({
      apiKey: token,
      mode: "live",
      products,
      failEndpoints: "auth",
    });
    vi.stubGlobal("fetch", apiFail.fetch);
    await expect(
      save.run(deps, { apiKey: token, mode: "live" }, "usr_owner"),
    ).rejects.toMatchObject({
      code: "webhook_setup_failed",
    });

    // Test connection checks the stored token (and reports invalid tokens).
    const testDeps = { ...SETUP_DEPS, db, env: ENV };
    vi.stubGlobal("fetch", api.fetch);
    await expect(polarConnector.admin.test?.(testDeps)).resolves.toEqual({
      ok: true,
      mode: "live",
    });
    const apiBad = createFakePolarApi({ apiKey: "someone_else", mode: "live", products });
    vi.stubGlobal("fetch", apiBad.fetch);
    await expect(polarConnector.admin.test?.(testDeps)).rejects.toMatchObject({
      code: "invalid_key",
    });

    // Disconnecting removes stored credentials and the import needs a token.
    await polarConnector.admin.disconnect?.(deps, "usr_owner");
    expect(await polarConnector.admin.view(deps)).toMatchObject({
      connected: false,
      verified: false,
      source: "none",
      apiKeyConfigured: false,
      webhookSecretConfigured: false,
    });
    await expect(importPolarCatalog({ db, env: ENV, fetch: api.fetch })).rejects.toMatchObject({
      code: "polar_not_configured",
    });

    // Environment-managed credentials take precedence and refuse edits.
    const managedEnv: PolarEnv = {
      ...ENV,
      POLAR_ACCESS_TOKEN: "polar_oat_env",
      POLAR_WEBHOOK_SECRET: "whsec_env_secret",
    };
    const managedDeps = { ...SETUP_DEPS, db, env: managedEnv };
    expect(await polarConnector.admin.view(managedDeps)).toMatchObject({
      source: "environment",
      apiKeyConfigured: true,
      webhookSecretConfigured: true,
      connected: true,
      verified: true,
    });
    await expect(save.run(managedDeps, { apiKey: "new_key" }, "usr_owner")).rejects.toMatchObject({
      code: "managed_by_environment",
    });
    await expect(polarConnector.admin.disconnect?.(managedDeps, "usr_owner")).rejects.toMatchObject(
      { code: "managed_by_environment" },
    );
  });

  it("20. promotion codes: coupon template, partner code, toggling, taken check and mapping", async () => {
    const apiKey = "polar_oat_test_token";
    const api = createFakePolarApi({ apiKey, mode: "sandbox" });
    vi.stubGlobal("fetch", api.fetch);
    await polarCredentials.save(db, ENV, {
      apiKey,
      webhookSecret: POLAR_WEBHOOK_SECRET,
      mode: "sandbox",
      actorUserId: "usr_owner",
    });
    const issuer = await polarConnector.promotionCodes({ db, env: ENV });
    if (!issuer) throw new Error("Polar promotion code issuer missing");

    const programName = `Polar Promo Program ${++seq}`;
    const programId = await createProgramForTest(
      db,
      {
        name: programName,
        destinationUrl: "https://saas.example.com/",
        discount: { bps: 2000, duration: "repeating", months: 3 },
        webProductIds: ["prod_polar_pro"],
      },
      { promotions: issuer },
    );
    const [savedProgram] = await db.select().from(programs).where(eq(programs.id, programId));
    expect(savedProgram?.couponId).toMatch(/^brc1_/);
    expect(decodeCouponTemplate(savedProgram?.couponId ?? "")).toEqual({
      name: programName,
      percentOff: 20,
      duration: "repeating",
      durationInMonths: 3,
      appliesToProducts: ["prod_polar_pro"],
    });
    expect(api.discounts).toHaveLength(0);

    const partnerId = await createPartner(
      db,
      issuer,
      {
        name: "Promo Partner",
        email: "promo-partner@example.com",
        programId,
        externalId: null,
        approve: true,
      },
      "usr_owner",
    );
    expect(api.discounts).toHaveLength(1);
    const [codeRow] = await db
      .select()
      .from(promotionCodes)
      .where(eq(promotionCodes.partnerId, partnerId));
    expect(codeRow).toMatchObject({
      partnerId,
      programId,
      externalId: api.discounts[0]?.id,
      couponId: savedProgram?.couponId,
      origin: "created",
    });
    expect(api.discounts[0]).toMatchObject({
      name: programName,
      type: "percentage",
      basis_points: 2000,
      duration: "repeating",
      duration_in_months: 3,
      code: codeRow?.code,
    });
    const createCall = api.calls.find(
      (call) => call.method === "POST" && call.path === "/v1/discounts/",
    );
    expect(createCall?.body).toMatchObject({
      name: programName,
      type: "percentage",
      basis_points: 2000,
      duration: "repeating",
      duration_in_months: 3,
      code: codeRow?.code,
      products: ["prod_polar_pro"],
      metadata: { betterrewards_partner_id: partnerId },
    });

    // Toggle the partner code off and on again in Polar.
    expect(
      await syncPromotionCode(
        db,
        issuer,
        { id: codeRow?.id ?? "", externalId: codeRow?.externalId ?? "" },
        false,
      ),
    ).toBe(true);
    let [storedCode] = await db
      .select()
      .from(promotionCodes)
      .where(eq(promotionCodes.id, codeRow?.id ?? ""));
    expect(storedCode?.active).toBe(false);
    expect(api.discounts[0]?.ends_at).toBeTruthy();
    await expect(issuer.promotionCodeActive(codeRow?.externalId ?? "")).resolves.toBe(false);
    expect(
      await syncPromotionCode(
        db,
        issuer,
        { id: codeRow?.id ?? "", externalId: codeRow?.externalId ?? "" },
        true,
      ),
    ).toBe(true);
    [storedCode] = await db
      .select()
      .from(promotionCodes)
      .where(eq(promotionCodes.id, codeRow?.id ?? ""));
    expect(storedCode?.active).toBe(true);
    expect(api.discounts[0]?.ends_at).toBeNull();

    // Taken-code checks see both the local code and an active code that exists only in Polar.
    await expect(isCodeAvailable(db, issuer, codeRow?.code ?? "")).resolves.toBe(false);
    await issuer.createPromotionCode({
      couponId: savedProgram?.couponId ?? "",
      code: "PROVIDERONLY",
      metadata: {},
    });
    await expect(isCodeAvailable(db, issuer, "PROVIDERONLY")).resolves.toBe(false);
    await expect(isCodeAvailable(db, issuer, "FREECODE")).resolves.toBe(true);

    // Map an existing Polar discount code to another partner (read access).
    api.pushDiscount(
      polarDiscountPayload({
        id: "disc_existing",
        name: "Existing Polar Discount",
        code: "EXISTING15",
        type: "percentage",
        basis_points: 1500,
        duration: "once",
        products: [{ id: "prod_polar_pro" }],
      }),
    );
    const secondPartner = await createPartnerForTest(
      db,
      programId,
      { name: "Mapped Partner", email: "mapped@example.com" },
      { promotions: null },
    );
    await mapPromotionCode(db, issuer, secondPartner, "disc_existing", "usr_owner");
    const [mapped] = await db
      .select()
      .from(promotionCodes)
      .where(
        and(
          eq(promotionCodes.partnerId, secondPartner),
          eq(promotionCodes.externalId, "disc_existing"),
        ),
      );
    expect(mapped).toMatchObject({
      code: "EXISTING15",
      externalId: "disc_existing",
      origin: "mapped",
    });
    expect(decodeCouponTemplate(mapped?.couponId ?? "")).toEqual({
      name: "Existing Polar Discount",
      percentOff: 15,
      duration: "once",
      durationInMonths: null,
      appliesToProducts: ["prod_polar_pro"],
    });
  });
});
