import { CLICK_ENV } from "../helpers/clicks";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type CanonicalBillingEvent,
  recordAndApplyCanonicalEvent,
} from "~/server/billing/canonical";
import { applyReversal, recordEarning } from "~/server/billing/ledger";
import type { Database } from "~/server/db/index";
import {
  auditEvents,
  commissionEntries,
  programs,
  referralCodes,
  referrals,
  settings,
  webhookDeliveries,
  webhookEndpoints,
} from "~/server/db/schema/index";
import type { JobSender } from "~/server/queue";
import {
  createWebhookEndpoint,
  decryptChatWebhookUrl,
  deliverDueWebhooks,
  encryptChatWebhookUrl,
  sendTestWebhook,
} from "~/server/services/webhooks";
import { emitChange, instanceChanged } from "~/server/services/change-events";
import { applyToProgram, setPartnerStatus } from "~/server/services/partners";
import { listWebhooks } from "~/server/services/queries";
import { loadPartnerTerms } from "~/server/services/terms";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import { NOW } from "../helpers/clock";
import {
  createPartnerForTest,
  createProgramForTest,
  seedSettings,
  seedUser,
} from "../helpers/factories";
import { createTestDatabase, resetTestDatabase } from "../helpers/test-db";

// Sale notifications (plan phase 1): events queued by the ledger kernel in its transaction,
// delivered over the webhook pipeline to signed webhooks and to Slack/Discord destinations.

const AUTH_SECRET = "x".repeat(32);
const OLD_SECRET = "o".repeat(32);
const SLACK_URL = "https://hooks.slack.com/services/T00000000/B00000000/secretsegmentvalue";
const DISCORD_URL = "https://discord.com/api/webhooks/123456789012345678/secretsegmentvalue";

type ScenarioCtx = {
  clickId: string;
  customerKey: string;
  paymentKey: string;
  partnerId: string;
  programId: string;
  externalId: string;
};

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
    refunded?: { amountMinor: number; incremental?: boolean };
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

type Payload = { id: string; type: string; created: number; data: Record<string, unknown> };

const capturingFetch = () => {
  const calls: { url: string; headers: Headers; body: string }[] = [];
  const fetchFn = (async (url: unknown, init?: RequestInit) => {
    calls.push({
      url: String(url),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  return { calls, fetchFn };
};

describe("sale notifications", () => {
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

  async function scenario(
    programOverrides: Parameters<typeof createProgramForTest>[1] = {},
    partnerOverrides: Parameters<typeof createPartnerForTest>[2] = {},
  ): Promise<ScenarioCtx> {
    const n = ++seq;
    const programId = await createProgramForTest(db, {
      name: `Sale Program ${n}`,
      destinationUrl: "https://saas.example.com/",
      webProductIds: [],
      ...programOverrides,
    });
    const partnerId = await createPartnerForTest(db, programId, {
      name: "Lin Example",
      email: `sale${n}@example.com`,
      externalId: `ext-sale-${n}`,
      ...partnerOverrides,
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
    return {
      partnerId,
      programId,
      externalId: partnerOverrides.externalId ?? `ext-sale-${n}`,
      clickId,
      customerKey: `paddle:cus_sale_${n}`,
      paymentKey: `paddle:pay_sale_${n}`,
    };
  }

  async function addEndpoint(overrides: Partial<typeof webhookEndpoints.$inferInsert> = {}) {
    const n = ++seq;
    const [row] = await db
      .insert(webhookEndpoints)
      .values({
        id: `whe_sale_${n}`,
        url: "https://hooks.example.com/rewards",
        eventTypes: [],
        ...overrides,
      })
      .returning();
    return row!;
  }

  async function payloadsFor(endpointId: string, type?: string): Promise<Payload[]> {
    const rows = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, endpointId))
      .orderBy(webhookDeliveries.createdAt);
    return rows
      .map((row) => row.payload as Payload)
      .filter((payload) => !type || payload.type === type);
  }

  it("queues commission.created in the earning transaction, once per payment", async () => {
    const ctx = await scenario();
    const endpoint = await addEndpoint();
    const event = payment(ctx, `evt_sale_${seq}_a`);
    const first = await apply(event);
    expect(first.outcome).toMatchObject({ result: "earned" });

    const created = (await payloadsFor(endpoint.id, "commission.created"))[0];
    expect(created?.data).toMatchObject({
      partner_id: ctx.partnerId,
      partner_external_id: ctx.externalId,
      program_id: ctx.programId,
      customer_id: ctx.customerKey,
      first_sale: true,
      revenue: { amount: 5000, currency: "usd" },
      commission: { amount: 1000, currency: "usd" },
      available_at: Math.floor(new Date(NOW.getTime() + 30 * 24 * 60 * 60 * 1000).getTime() / 1000),
      // Paid in Paddle's sandbox.
      test: true,
    });
    expect(created?.data.entry_id).toBe(first.outcome.entryId);
    // Delivery was woken, not left for the schedule.
    expect(sent.some((job) => job.name === "webhook-delivery")).toBe(true);

    // The same payment redelivered neither earns nor announces again.
    expect((await apply(event)).duplicate).toBe(true);
    expect(await payloadsFor(endpoint.id, "commission.created")).toHaveLength(1);

    // A second payment from this customer is not a first sale.
    await apply(
      payment(ctx, `evt_sale_${seq}_b`, {
        paymentKey: `${ctx.paymentKey}_2`,
        transactionId: `${ctx.paymentKey}_2`,
      }),
    );
    const all = await payloadsFor(endpoint.id, "commission.created");
    expect(all).toHaveLength(2);
    expect(all[1]?.data.first_sale).toBe(false);
  });

  it("marks commissions of test payments, and their refunds, for good", async () => {
    const ctx = await scenario();
    const endpoint = await addEndpoint();
    const live = await scenario();
    await apply(payment(ctx, "evt_mark_test"));
    await apply(
      refund(ctx.paymentKey, "evt_mark_test_refund", { refunded: { amountMinor: 1000 } }),
    );
    await apply({ ...payment(live, "evt_mark_live"), environment: "Production" });

    const rows = await db
      .select({
        id: commissionEntries.id,
        partnerId: commissionEntries.partnerId,
        kind: commissionEntries.kind,
        test: commissionEntries.test,
      })
      .from(commissionEntries);
    const of = (partnerId: string) =>
      rows
        .filter((row) => row.partnerId === partnerId)
        .map(({ kind, test }) => `${kind}:${test}`)
        .toSorted();
    expect(of(ctx.partnerId)).toEqual(["earning:true", "reversal:true"]);
    expect(of(live.partnerId)).toEqual(["earning:false"]);
    const created = await payloadsFor(endpoint.id, "commission.created");
    expect(created.find((payload) => payload.data.partner_id === live.partnerId)?.data.test).toBe(
      false,
    );

    // Append-only: a test commission never turns into a real one.
    await expect(
      db
        .update(commissionEntries)
        .set({ test: false })
        .where(eq(commissionEntries.id, rows.find((row) => row.test)?.id ?? "")),
    ).rejects.toMatchObject({ cause: { message: expect.stringContaining("append-only") } });
  });

  it("a rolled-back earning leaves no event", async () => {
    const ctx = await scenario();
    const endpoint = await addEndpoint();
    await apply(payment(ctx, `evt_sale_${seq}_ok`));
    expect(await payloadsFor(endpoint.id, "commission.created")).toHaveLength(1);

    const [referral] = await db
      .select()
      .from(referrals)
      .where(eq(referrals.customerKey, ctx.customerKey));
    const terms = await loadPartnerTerms(db, ctx.partnerId);
    await expect(
      db.transaction(async (tx) => {
        await recordEarning(tx, {
          referral: referral!,
          terms: terms!,
          payment: {
            paymentKey: `${ctx.paymentKey}_rollback`,
            currency: "usd",
            occurredAt: NOW,
            lineItems: [{ amount: 5000, taxAmount: 0, productId: null }],
          },
          items: [{ productId: null, amount: 5000, eligible: true }],
          eventId: "evt_rollback",
          now: NOW,
        });
        throw new Error("roll back");
      }),
    ).rejects.toThrow("roll back");
    expect(await payloadsFor(endpoint.id, "commission.created")).toHaveLength(1);
    const entries = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, `${ctx.paymentKey}_rollback`));
    expect(entries).toHaveLength(0);
  });

  it("carries revenue and commission in their own currencies for a flat rate", async () => {
    const ctx = await scenario({ rate: { type: "flat", amount: 2500, currency: "eur" } });
    const endpoint = await addEndpoint();
    await apply(payment(ctx, `evt_sale_${seq}_flat`));
    const created = (await payloadsFor(endpoint.id, "commission.created"))[0];
    expect(created?.data.revenue).toEqual({ amount: 5000, currency: "usd" });
    expect(created?.data.commission).toEqual({ amount: 2500, currency: "eur" });
  });

  it("a refund before its payment announces created then reversed in full", async () => {
    const ctx = await scenario();
    const endpoint = await addEndpoint();
    const early = await apply(refund(ctx.paymentKey, `evt_sale_${seq}_early`));
    expect(early.outcome.result).toBe("skipped");
    expect(await payloadsFor(endpoint.id)).toHaveLength(0);

    await apply(payment(ctx, `evt_sale_${seq}_late`));
    const reversed = (await payloadsFor(endpoint.id, "commission.reversed"))[0];
    expect(reversed?.data).toMatchObject({
      partner_id: ctx.partnerId,
      program_id: ctx.programId,
      commission: { amount: -1000, currency: "usd" },
      reason: "refund",
      full: true,
    });
    expect(await payloadsFor(endpoint.id, "commission.created")).toHaveLength(1);
  });

  it("announces partial reversals as negative shares, and nothing when restored", async () => {
    const ctx = await scenario();
    const endpoint = await addEndpoint();
    await apply(payment(ctx, `evt_sale_${seq}_p`));

    const partial = refund(ctx.paymentKey, `evt_sale_${seq}_half`, {
      refunded: { amountMinor: 2500 },
    });
    await apply(partial);
    await apply(partial); // duplicate delivery
    let reversed = await payloadsFor(endpoint.id, "commission.reversed");
    expect(reversed).toHaveLength(1);
    expect(reversed[0]?.data).toMatchObject({
      commission: { amount: -500, currency: "usd" },
      reason: "refund",
      full: false,
    });

    // The rest voids the earning; the event carries only the share it took back.
    await apply(
      refund(ctx.paymentKey, `evt_sale_${seq}_rest`, { refunded: { amountMinor: 5000 } }),
    );
    reversed = await payloadsFor(endpoint.id, "commission.reversed");
    expect(reversed).toHaveLength(2);
    expect(reversed[1]?.data).toMatchObject({
      commission: { amount: -500, currency: "usd" },
      full: true,
    });
  });

  it("a won dispute restores silently; a kernel re-apply (eventId null) announces nothing", async () => {
    const ctx = await scenario();
    const endpoint = await addEndpoint();
    await apply(payment(ctx, `evt_sale_${seq}_d`));
    await apply(
      refund(ctx.paymentKey, `evt_sale_${seq}_open`, {
        reason: "dispute",
        transactionId: "dp_sale_1",
        reversible: true,
      }),
    );
    expect(await payloadsFor(endpoint.id, "commission.reversed")).toHaveLength(1);

    await apply({
      kind: "transaction.refund_reversed",
      provider: "paddle",
      eventId: `evt_sale_${seq}_won`,
      eventType: "dispute.won",
      environment: "Sandbox",
      transactionId: "dp_sale_1",
      paymentKey: ctx.paymentKey,
      match: { transactionId: "dp_sale_1" },
    });
    expect(await payloadsFor(endpoint.id, "commission.reversed")).toHaveLength(1);

    // Re-applying the charge after a restore (eventId null) writes a reversal with no event.
    const [earning] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.paymentKey, ctx.paymentKey));
    await db.transaction(async (tx) =>
      applyReversal(tx, {
        earning: earning!,
        chargeAmount: 5000,
        reversedAmount: 2500,
        voidWhenFull: false,
        eventId: null,
        voidReason: "refund",
        now: NOW,
      }),
    );
    expect(await payloadsFor(endpoint.id, "commission.reversed")).toHaveLength(1);
  });

  it("announces pending applications only, including re-applications", async () => {
    const ctx = await scenario();
    const endpoint = await addEndpoint();
    const [program] = await db.select().from(programs).where(eq(programs.id, ctx.programId));
    const input = {
      userId: null,
      email: "applicant@example.com",
      program: { slug: program!.slug },
      name: "New Applicant",
      note: null,
    };
    const applied = await applyToProgram(db, null, input, NOW);
    expect(applied.status).toBe("pending");
    let announced = await payloadsFor(endpoint.id, "partner.applied");
    expect(announced).toHaveLength(1);
    expect(announced[0]?.data).toEqual({ partner_id: applied.id, program_id: ctx.programId });

    // Applying again while pending is not a new application.
    await applyToProgram(db, null, input, NOW);
    expect(await payloadsFor(endpoint.id, "partner.applied")).toHaveLength(1);

    // Rejected, then applying again announces again.
    await setPartnerStatus(db, null, applied.id, "rejected", "usr_owner", { now: NOW });
    await applyToProgram(db, null, input, NOW);
    announced = await payloadsFor(endpoint.id, "partner.applied");
    expect(announced).toHaveLength(2);

    // Auto-approved applications are not announced as pending.
    const updated = await db
      .update(settings)
      .set({ autoApprovePartners: true })
      .returning({ id: settings.id });
    if (updated.length === 0) await seedSettings(db, { autoApprovePartners: true });
    const auto = await applyToProgram(
      db,
      null,
      { ...input, email: "auto@example.com", name: "Auto Applicant" },
      NOW,
    );
    expect(auto.status).toBe("approved");
    expect(await payloadsFor(endpoint.id, "partner.applied")).toHaveLength(2);
  });

  it("keeps chat destinations out of change events and honour subscriptions", async () => {
    const ctx = await scenario();
    const slack = await addEndpoint({
      kind: "slack",
      url: "https://hooks.slack.com/services/•••",
      urlEncrypted: encryptChatWebhookUrl(AUTH_SECRET, SLACK_URL),
    });
    const discordPayoutOnly = await addEndpoint({
      kind: "discord",
      url: "https://discord.com/api/webhooks/•••",
      urlEncrypted: encryptChatWebhookUrl(AUTH_SECRET, DISCORD_URL),
      eventTypes: ["payout.confirmed"],
    });
    const webhook = await addEndpoint();

    await apply(payment(ctx, `evt_sale_${seq}_chat`));
    expect(await payloadsFor(slack.id, "commission.created")).toHaveLength(1);
    expect(await payloadsFor(discordPayoutOnly.id, "commission.created")).toHaveLength(0);
    expect(await payloadsFor(webhook.id, "commission.created")).toHaveLength(1);

    await emitChange(db, instanceChanged, NOW);
    expect(await payloadsFor(slack.id, "instance.updated")).toHaveLength(0);
    expect(await payloadsFor(discordPayoutOnly.id, "instance.updated")).toHaveLength(0);
    expect(await payloadsFor(webhook.id, "instance.updated")).toHaveLength(1);
  });

  it("validates chat URLs by parsed host and path, and seals them masked", async () => {
    const actor = { userId: "usr_owner" };
    const policy = { allowPrivate: false };
    const credentialedSlack = ["https://user", "@hooks.slack.com/services/T/B/x"].join("");
    const bad: [string, "slack" | "discord"][] = [
      ["https://hooks.slack.com.evil.test/services/T/B/x", "slack"],
      ["https://evil.test/?u=https://hooks.slack.com/services/T/B/x", "slack"],
      ["http://hooks.slack.com/services/T/B/x", "slack"],
      ["https://hooks.slack.com:8443/services/T/B/x", "slack"],
      [credentialedSlack, "slack"],
      ["https://discord.com.evil.test/api/webhooks/1/x", "discord"],
      ["https://discord.com/api/webhooks/1", "discord"],
    ];
    for (const [url, kind] of bad) {
      await expect(
        createWebhookEndpoint(
          db,
          { url, description: null, eventTypes: [], kind },
          actor,
          policy,
          AUTH_SECRET,
        ),
      ).rejects.toMatchObject({ code: "invalid_chat_url" });
    }
    // Chat destinations cannot subscribe to change notices.
    await expect(
      createWebhookEndpoint(
        db,
        { url: SLACK_URL, description: null, eventTypes: ["instance.updated"], kind: "slack" },
        actor,
        policy,
        AUTH_SECRET,
      ),
    ).rejects.toMatchObject({ code: "invalid_event_types" });

    const slack = await createWebhookEndpoint(
      db,
      { url: SLACK_URL, description: null, eventTypes: [], kind: "slack" },
      actor,
      policy,
      AUTH_SECRET,
    );
    expect(slack.url).toBe("https://hooks.slack.com/services/•••");
    expect(JSON.stringify(slack)).not.toContain("secretsegmentvalue");
    expect(decryptChatWebhookUrl(AUTH_SECRET, slack.urlEncrypted ?? "")).toBe(SLACK_URL);

    const discord = await createWebhookEndpoint(
      db,
      { url: DISCORD_URL, description: null, eventTypes: [], kind: "discord" },
      actor,
      policy,
      AUTH_SECRET,
    );
    expect(discord.url).toBe("https://discord.com/api/webhooks/•••");

    // Neither the console list nor the audit log carries the sealed URL or the secret.
    const listed = await listWebhooks(db);
    const shown = listed.endpoints.find((row) => row.id === slack.id);
    expect(shown).not.toHaveProperty("urlEncrypted");
    expect(JSON.stringify(listed)).not.toContain("secretsegmentvalue");
    const audits = await db.select().from(auditEvents);
    expect(JSON.stringify(audits)).not.toContain("secretsegmentvalue");
  });

  it("delivers rendered chat messages with no signature, escaping names", async () => {
    const ctx = await scenario({}, { name: "@everyone <@U123>", email: `chat${seq}@example.com` });
    await createWebhookEndpoint(
      db,
      { url: SLACK_URL, description: null, eventTypes: [], kind: "slack" },
      { userId: "usr_owner" },
      { allowPrivate: false },
      AUTH_SECRET,
    );
    await createWebhookEndpoint(
      db,
      { url: DISCORD_URL, description: null, eventTypes: [], kind: "discord" },
      { userId: "usr_owner" },
      { allowPrivate: false },
      AUTH_SECRET,
    );
    await apply(payment(ctx, `evt_sale_${seq}_send`));

    const { calls, fetchFn } = capturingFetch();
    const outcome = await deliverDueWebhooks(db, {
      authSecret: AUTH_SECRET,
      appUrl: "https://rewards.example.com/",
      now: () => NOW,
      fetch: fetchFn,
    });
    expect(outcome.delivered).toBe(2);

    const slackCall = calls.find((call) => call.url === SLACK_URL);
    const discordCall = calls.find((call) => call.url === DISCORD_URL);
    expect(slackCall?.headers.get("BetterRewards-Signature")).toBeNull();
    expect(slackCall?.headers.get("idempotency-key")).toBeTruthy();
    const slackBody = JSON.parse(slackCall?.body ?? "{}") as { text?: string; content?: string };
    expect(slackBody.content).toBeUndefined();
    expect(slackBody.text).toContain("&lt;@U123&gt;");
    expect(slackBody.text).toContain("Sale Program");
    expect(slackBody.text).toContain("$10.00");
    expect(slackBody.text).toContain("https://rewards.example.com/admin/commissions");

    const discordBody = JSON.parse(discordCall?.body ?? "{}") as {
      content?: string;
      allowed_mentions?: unknown;
    };
    expect(discordBody.allowed_mentions).toEqual({ parse: [] });
    expect(discordBody.content).not.toContain("@everyone");
    expect(discordBody.content).not.toContain("<@U123>");
  });

  it("opens chat URLs sealed under the previous secret, in delivery and the test button", async () => {
    const slack = await createWebhookEndpoint(
      db,
      { url: SLACK_URL, description: null, eventTypes: [], kind: "slack" },
      { userId: "usr_owner" },
      { allowPrivate: false },
      OLD_SECRET,
    );
    const ctx = await scenario();
    await apply(payment(ctx, `evt_sale_${seq}_rot`));

    const { calls, fetchFn } = capturingFetch();
    const outcome = await deliverDueWebhooks(db, {
      authSecret: AUTH_SECRET,
      previousAuthSecret: OLD_SECRET,
      now: () => NOW,
      fetch: fetchFn,
    });
    expect(outcome.delivered).toBeGreaterThanOrEqual(1);
    expect(calls.some((call) => call.url === SLACK_URL)).toBe(true);

    const testRun = capturingFetch();
    const result = await sendTestWebhook(db, {
      endpointId: slack.id,
      authSecret: AUTH_SECRET,
      previousAuthSecret: OLD_SECRET,
      appUrl: "https://rewards.example.com/",
      fetch: testRun.fetchFn,
      now: NOW,
    });
    expect(result.ok).toBe(true);
    const body = JSON.parse(testRun.calls[0]?.body ?? "{}") as { text?: string };
    expect(body.text).toContain("Test partner earned $15.00");
    const deliveries = await payloadsFor(slack.id, "commission.created");
    expect(deliveries.some((payload) => payload.data.entry_id === "ent_test_000000000000")).toBe(
      true,
    );
  });

  it("fails chat delivery with a reconnect error, never the address, when it cannot be read", async () => {
    const slack = await createWebhookEndpoint(
      db,
      { url: SLACK_URL, description: null, eventTypes: [], kind: "slack" },
      { userId: "usr_owner" },
      { allowPrivate: false },
      AUTH_SECRET,
    );
    await db
      .update(webhookEndpoints)
      .set({ urlEncrypted: encryptChatWebhookUrl("z".repeat(32), SLACK_URL) })
      .where(eq(webhookEndpoints.id, slack.id));
    const ctx = await scenario();
    await apply(payment(ctx, `evt_sale_${seq}_bad`));

    const { calls, fetchFn } = capturingFetch();
    const outcome = await deliverDueWebhooks(db, {
      authSecret: AUTH_SECRET,
      now: () => NOW,
      fetch: fetchFn,
    });
    expect(outcome).toMatchObject({ delivered: 0, retried: 1 });
    expect(calls).toHaveLength(0);
    const [delivery] = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, slack.id));
    expect(delivery?.lastError).toContain("reconnect");
    expect(delivery?.lastError).not.toContain("secretsegmentvalue");
    expect(delivery?.lastError).not.toContain("hooks.slack.com");
  });

  it("renders a deleted partner as a partner instead of failing", async () => {
    const ctx = await scenario();
    const slack = await createWebhookEndpoint(
      db,
      { url: SLACK_URL, description: null, eventTypes: [], kind: "slack" },
      { userId: "usr_owner" },
      { allowPrivate: false },
      AUTH_SECRET,
    );
    // A queued sale whose partner (and program) no longer exist at send time.
    await db.insert(webhookDeliveries).values({
      id: "whd_sale_gone",
      endpointId: slack.id,
      eventId: "evt_sale_gone",
      eventType: "commission.created",
      payload: {
        id: "evt_sale_gone",
        type: "commission.created",
        created: Math.floor(NOW.getTime() / 1000),
        data: {
          entry_id: "ent_sale_gone",
          partner_id: "ptr_deleted",
          partner_external_id: null,
          program_id: "prg_deleted",
          customer_id: ctx.customerKey,
          first_sale: true,
          revenue: { amount: 5000, currency: "usd" },
          commission: { amount: 1000, currency: "usd" },
          available_at: Math.floor(NOW.getTime() / 1000),
        },
      },
      nextAttemptAt: NOW,
    });
    const { calls, fetchFn } = capturingFetch();
    const outcome = await deliverDueWebhooks(db, {
      authSecret: AUTH_SECRET,
      now: () => NOW,
      fetch: fetchFn,
    });
    expect(outcome.delivered).toBe(1);
    const body = JSON.parse(calls[0]?.body ?? "{}") as { text?: string };
    expect(body.text).toContain("a partner earned $10.00");
    expect(body.text).toContain("a program");
  });
});
