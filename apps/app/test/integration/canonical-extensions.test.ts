import { CLICK_ENV } from "../helpers/clicks";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type CanonicalBillingEvent,
  type CanonicalLineItem,
  recordAndApplyCanonicalEvent,
} from "~/server/billing/canonical";
import type { Database } from "~/server/db/index";
import {
  billingEvents,
  commissionEntries,
  commissionEntryItems,
  referralCodes,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import { NOW } from "../helpers/clock";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";

const AUTH_SECRET = "x".repeat(32);

type ScenarioCtx = { clickId: string; customerKey: string; paymentKey: string };

const sorted = (lines: string[]) => lines.toSorted();

const payment = (
  ctx: ScenarioCtx,
  eventId: string,
  extra: Partial<Extract<CanonicalBillingEvent, { kind: "transaction.succeeded" }>> = {},
): CanonicalBillingEvent => ({
  kind: "transaction.succeeded",
  provider: "paddle",
  eventId,
  eventType: "transaction.completed",
  environment: "Sandbox",
  transactionId: ctx.paymentKey,
  originalTransactionId: ctx.customerKey,
  customerKey: ctx.customerKey,
  candidateCustomerKeys: [ctx.customerKey],
  paymentKey: ctx.paymentKey,
  productId: "prod_default",
  amountMinor: 5000,
  currency: "usd",
  occurredAt: NOW,
  attribution: { clickId: ctx.clickId },
  ...extra,
});

const refund = (
  paymentKey: string,
  eventId: string,
  input: {
    reason?: string;
    transactionId?: string | null;
    refunded?: { amountMinor: number; ofMinor?: number; incremental?: boolean };
    reversible?: boolean;
  } = {},
): CanonicalBillingEvent => ({
  kind: "transaction.refunded",
  provider: "paddle",
  eventId,
  eventType: "adjustment.created",
  environment: "Sandbox",
  transactionId: input.transactionId ?? null,
  paymentKey,
  reason: input.reason ?? "refund",
  ...(input.refunded ? { refunded: input.refunded } : {}),
  ...(input.reversible ? { reversible: true } : {}),
});

/** A won dispute (restores what the dispute with this id reversed). */
const won = (ctx: ScenarioCtx, eventId: string, disputeId: string): CanonicalBillingEvent => ({
  kind: "transaction.refund_reversed",
  provider: "paddle",
  eventId,
  eventType: "dispute.won",
  environment: "Sandbox",
  transactionId: disputeId,
  paymentKey: ctx.paymentKey,
  match: { transactionId: disputeId },
});

/** A dispute opened: reverses the payment, reversibly. */
const opened = (ctx: ScenarioCtx, eventId: string, disputeId: string) =>
  refund(ctx.paymentKey, eventId, {
    reason: "dispute",
    transactionId: disputeId,
    reversible: true,
  });

describe("canonical pipeline extensions for web providers", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let seq = 0;
  const sent: { name: string; data: object }[] = [];
  const jobs: JobSender = {
    async send(name, data) {
      sent.push({ name, data });
      return "job";
    },
  };

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });

  beforeEach(async () => {
    await resetTestDatabase(db);
    await seedUser(db);
    sent.length = 0;
  });

  afterAll(async () => {
    await drop?.();
  });

  async function apply(event: CanonicalBillingEvent) {
    return recordAndApplyCanonicalEvent({
      db,
      jobs,
      env: { AUTH_SECRET: AUTH_SECRET },
      event,
      now: NOW,
    });
  }

  async function scenario(programOverrides: Parameters<typeof createProgramForTest>[1] = {}) {
    const n = ++seq;
    const programId = await createProgramForTest(db, {
      name: `Canonical Program ${n}`,
      destinationUrl: "https://saas.example.com/",
      webProductIds: [],
      ...programOverrides,
    });
    const partnerId = await createPartnerForTest(db, programId, {
      name: `Canonical Partner ${n}`,
      email: `canonical${n}@example.com`,
    });
    const [code] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    const clickId = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: (await findActiveCode(db, code?.code ?? ""))!,
        source: "snippet",
        landingUrl: `https://saas.example.com/?via=${code?.code ?? ""}`,
        userAgent: "Mozilla/5.0",
      },
    );
    const suffix = `canon_${n}`;
    return {
      partnerId,
      clickId,
      customerKey: `paddle:cus_${suffix}`,
      paymentKey: `paddle:pay_${suffix}`,
    };
  }

  async function ledgerFor(paymentKey: string): Promise<string[]> {
    const rows = await db.select().from(commissionEntries);
    const earning = rows.find((row) => row.kind === "earning" && row.paymentKey === paymentKey);
    if (!earning) return [];
    const text = (row: (typeof rows)[number]) =>
      `${row.kind} ${row.amount} ${row.state}${row.voidReason ? ` ${row.voidReason}` : ""}`;
    return [
      text(earning),
      ...rows
        .filter((row) => row.reversesEntryId === earning.id)
        .map(text)
        .toSorted(),
    ];
  }

  it("records an earning per line with web product eligibility", async () => {
    const ctx = await scenario({ webProductIds: ["prod_canon_a"] });
    const lineItems: CanonicalLineItem[] = [
      { productId: "prod_canon_a", amountMinor: 3000, taxMinor: 300 },
      { productId: "prod_canon_b", amountMinor: 2000, taxMinor: 100 },
      { productId: null, amountMinor: 1000, taxMinor: 0 },
    ];
    const result = await apply(
      payment(ctx, "paddle:evt_lines_restricted", {
        productId: "prod_canon_a",
        amountMinor: 6000,
        taxMinor: 400,
        lineItems,
      }),
    );
    expect(result.outcome).toMatchObject({ result: "earned", amount: 740, currency: "usd" });
    const entryId = result.outcome.entryId as string;
    const [entry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.id, entryId));
    expect(entry?.commissionableRevenue).toBe(3700);
    const items = await db
      .select()
      .from(commissionEntryItems)
      .where(eq(commissionEntryItems.entryId, entryId))
      .orderBy(asc(commissionEntryItems.position));
    expect(items.map((item) => [item.productId, item.amount, item.eligible])).toEqual([
      ["prod_canon_a", 2700, true],
      ["prod_canon_b", 1900, false],
      [null, 1000, true],
    ]);
  });

  it("counts every line when the program has no product restriction", async () => {
    const ctx = await scenario({ webProductIds: [] });
    const result = await apply(
      payment(ctx, "paddle:evt_lines_all", {
        amountMinor: 5000,
        taxMinor: 400,
        lineItems: [
          { productId: "prod_canon_a", amountMinor: 3000, taxMinor: 300 },
          { productId: "prod_canon_b", amountMinor: 2000, taxMinor: 100 },
        ],
      }),
    );
    // (3000 - 300) + (2000 - 100) = 4600; 20% = 920
    expect(result.outcome).toMatchObject({ result: "earned", amount: 920 });
    const items = await db
      .select()
      .from(commissionEntryItems)
      .where(eq(commissionEntryItems.entryId, result.outcome.entryId as string))
      .orderBy(asc(commissionEntryItems.position));
    expect(items.map((item) => [item.productId, item.amount, item.eligible])).toEqual([
      ["prod_canon_a", 2700, true],
      ["prod_canon_b", 1900, true],
    ]);
  });

  it("keeps the whole-payment behaviour without lineItems", async () => {
    const ctx = await scenario({ webProductIds: ["prod_canon_a"] });
    const result = await apply(
      payment(ctx, "paddle:evt_no_lines", {
        productId: "prod_other",
        amountMinor: 5000,
        taxMinor: 500,
      }),
    );
    // One line for the event's productId, net of tax: 4500 * 20% = 900.
    expect(result.outcome).toMatchObject({ result: "earned", amount: 900 });
    const items = await db
      .select()
      .from(commissionEntryItems)
      .where(eq(commissionEntryItems.entryId, result.outcome.entryId as string));
    expect(items.map((item) => [item.productId, item.amount, item.eligible])).toEqual([
      ["prod_other", 5000, true],
    ]);
  });

  it("restores only the dispute's reversal when a dispute is won; refunds stand", async () => {
    const ctx = await scenario();
    expect(await apply(payment(ctx, "paddle:evt_disp_pay"))).toMatchObject({
      outcome: { result: "earned", amount: 1000 },
    });
    expect(
      await apply(
        refund(ctx.paymentKey, "paddle:evt_disp_refund", {
          transactionId: "re_dispute_case",
          refunded: { amountMinor: 1000, ofMinor: 5000, incremental: true },
        }),
      ),
    ).toMatchObject({ outcome: { result: "reversed", amount: -200 } });
    expect(
      await apply(
        refund(ctx.paymentKey, "paddle:evt_dispute_open", {
          reason: "dispute",
          transactionId: "dp_won",
          reversible: true,
        }),
      ),
    ).toMatchObject({ outcome: { result: "reversed", amount: -800 } });
    expect(await ledgerFor(ctx.paymentKey)).toEqual(
      sorted(["earning 1000 pending", "reversal -200 pending", "reversal -800 pending"]),
    );

    const restored = await apply({
      kind: "transaction.refund_reversed",
      provider: "paddle",
      eventId: "paddle:evt_dispute_won",
      eventType: "adjustment.updated",
      environment: "Sandbox",
      transactionId: "dp_won",
      paymentKey: ctx.paymentKey,
      match: { transactionId: "dp_won" },
    });
    expect(restored.outcome).toMatchObject({ result: "restored" });
    expect(restored.outcome.voidedReversals).toHaveLength(1);
    expect(await ledgerFor(ctx.paymentKey)).toEqual(
      sorted([
        "earning 1000 pending",
        "reversal -200 pending",
        "reversal -800 void refund_reversed",
      ]),
    );
  });

  it("a won dispute delivered before its opening keeps the commission", async () => {
    // After the payment: won, then opened.
    const paid = await scenario();
    await apply(payment(paid, "paddle:evt_ooo_pay"));
    expect((await apply(won(paid, "paddle:evt_ooo_won", "dp_ooo"))).outcome).toMatchObject({
      result: "skipped",
      reason: "nothing_to_restore",
      restoresTransactionId: "dp_ooo",
    });
    expect((await apply(opened(paid, "paddle:evt_ooo_open", "dp_ooo"))).outcome).toMatchObject({
      result: "skipped",
      reason: "already_restored",
    });
    expect(await ledgerFor(paid.paymentKey)).toEqual(["earning 1000 pending"]);

    // Before the payment: opened, won, then the payment.
    const early = await scenario();
    await apply(opened(early, "paddle:evt_early_open", "dp_early"));
    await apply(won(early, "paddle:evt_early_won", "dp_early"));
    expect((await apply(payment(early, "paddle:evt_early_pay"))).outcome).toMatchObject({
      result: "earned",
    });
    expect(await ledgerFor(early.paymentKey)).toEqual(["earning 1000 pending"]);
    // A dispute notifies the partner as a dispute, not a refund.
    const disputed = await scenario();
    await apply(payment(disputed, "paddle:evt_notify_pay"));
    await apply(opened(disputed, "paddle:evt_notify_open", "dp_notify"));
    expect(sent.map((job) => job.data)).toContainEqual(
      expect.objectContaining({ type: "commission_reversed", reason: "dispute" }),
    );
  });

  it("restores only the failed refund's reversal", async () => {
    const ctx = await scenario();
    await apply(payment(ctx, "paddle:evt_fail_pay"));
    expect(
      await apply(
        refund(ctx.paymentKey, "paddle:evt_refund_1", {
          transactionId: "re_fail_1",
          refunded: { amountMinor: 1000, ofMinor: 5000, incremental: true },
        }),
      ),
    ).toMatchObject({ outcome: { result: "reversed", amount: -200 } });
    expect(
      await apply(
        refund(ctx.paymentKey, "paddle:evt_refund_2", {
          transactionId: "re_fail_2",
          refunded: { amountMinor: 2500, ofMinor: 5000, incremental: true },
        }),
      ),
    ).toMatchObject({ outcome: { result: "reversed", amount: -500 } });

    const restored = await apply({
      kind: "transaction.refund_reversed",
      provider: "paddle",
      eventId: "paddle:evt_refund_2_failed",
      eventType: "refund.failed",
      environment: "Sandbox",
      transactionId: "re_fail_2",
      paymentKey: ctx.paymentKey,
      match: { transactionId: "re_fail_2" },
    });
    expect(restored.outcome).toMatchObject({ result: "restored" });
    expect(await ledgerFor(ctx.paymentKey)).toEqual(
      sorted([
        "earning 1000 pending",
        "reversal -200 pending",
        "reversal -500 void refund_reversed",
      ]),
    );
  });

  it("filters restoration by refund reason, and without match restores every reversal", async () => {
    const ctx = await scenario();
    await apply(payment(ctx, "paddle:evt_reason_pay"));
    await apply(
      refund(ctx.paymentKey, "paddle:evt_reason_refund", {
        transactionId: "shared_tx",
        refunded: { amountMinor: 1000, ofMinor: 5000, incremental: true },
      }),
    );
    await apply(
      refund(ctx.paymentKey, "paddle:evt_reason_dispute", {
        reason: "dispute",
        transactionId: "shared_tx",
        reversible: true,
      }),
    );
    const byReason = await apply({
      kind: "transaction.refund_reversed",
      provider: "paddle",
      eventId: "paddle:evt_reason_reversed",
      eventType: "dispute.won",
      environment: "Sandbox",
      paymentKey: ctx.paymentKey,
      match: { reason: "dispute" },
    });
    expect(byReason.outcome).toMatchObject({ result: "restored" });
    expect(await ledgerFor(ctx.paymentKey)).toEqual(
      sorted([
        "earning 1000 pending",
        "reversal -200 pending",
        "reversal -800 void refund_reversed",
      ]),
    );

    // A reversal without match restores the remaining refund reversal too.
    const all = await apply({
      kind: "transaction.refund_reversed",
      provider: "paddle",
      eventId: "paddle:evt_reason_all",
      eventType: "refund.reversed",
      environment: "Sandbox",
      paymentKey: ctx.paymentKey,
    });
    expect(all.outcome).toMatchObject({ result: "restored" });
    expect(await ledgerFor(ctx.paymentKey)).toEqual(
      sorted([
        "earning 1000 pending",
        "reversal -200 void refund_reversed",
        "reversal -800 void refund_reversed",
      ]),
    );
  });

  it("appends a reversal and never voids a reversible dispute refund", async () => {
    const ctx = await scenario();
    expect(await apply(payment(ctx, "paddle:evt_rev_pay"))).toMatchObject({
      outcome: { result: "earned", amount: 1000 },
    });
    expect(
      await apply(
        refund(ctx.paymentKey, "paddle:evt_rev_dispute", {
          reason: "dispute",
          transactionId: "dp_reversible",
          reversible: true,
        }),
      ),
    ).toMatchObject({ outcome: { result: "reversed", amount: -1000 } });
    expect(await ledgerFor(ctx.paymentKey)).toEqual(
      sorted(["earning 1000 pending", "reversal -1000 pending"]),
    );
    const [earning] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, ctx.paymentKey));
    expect(earning?.state).toBe("pending");
    expect(earning?.voidReason).toBeNull();
  });

  it("applies a refund delivered before its payment once the payment lands (web provider)", async () => {
    const ctx = await scenario();
    const early = await apply(
      refund(ctx.paymentKey, "paddle:evt_early_refund", {
        transactionId: "re_early",
        refunded: { amountMinor: 1000, ofMinor: 5000, incremental: true },
      }),
    );
    expect(early.outcome).toMatchObject({
      result: "skipped",
      reason: "no_earning_for_payment",
    });
    const [stored] = await db
      .select()
      .from(billingEvents)
      .where(eq(billingEvents.id, "paddle:evt_early_refund"));
    expect(stored).toMatchObject({
      refundedPaymentKey: ctx.paymentKey,
      refundAmountMinor: 1000,
    });

    const paid = await apply(payment(ctx, "paddle:evt_early_pay"));
    expect(paid.outcome).toMatchObject({
      result: "earned",
      amount: 1000,
      refunded: { result: "reversed", amount: -200 },
    });
    expect(await ledgerFor(ctx.paymentKey)).toEqual(
      sorted(["earning 1000 pending", "reversal -200 pending"]),
    );
    // The payment is already partially refunded: no commission-earned notification.
    expect(sent).toHaveLength(0);
  });
});
