import { createSign, createVerify, generateKeyPairSync } from "node:crypto";
import { createId } from "@betterrewards/core";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  commissionEntries,
  partners,
  payoutBatches,
  payouts,
  referrals,
  settings,
  users,
} from "~/server/db/schema/index";
import { savePayPalConfig } from "~/server/payout-providers/providers/paypal/config";
import {
  generateAndSaveWiseScaKey,
  readWiseConfig,
  saveWiseConfig,
} from "~/server/payout-providers/providers/wise/config";
import { clearPayPalTokenCache } from "~/server/payout-providers/providers/paypal/client";
import {
  createWisePayoutClient,
  payoutIdToWiseUuid,
  WISE_PAY_BY_HAND,
} from "~/server/payout-providers/providers/wise/client";
import {
  disconnectPayoutProvider,
  getAvailablePayeeMethods,
  type PayoutProviderEnv,
} from "~/server/payout-providers/registry";
import {
  executeBatchViaProvider,
  handleProviderWebhook,
  syncSubmittedPayouts,
  testPayoutProviderConnection,
} from "~/server/payout-providers/service";
import type { JobSender } from "~/server/queue";
import { membershipPayouts } from "~/server/services/partner-access";
import {
  getPayeeDetails,
  savePayeeDetails,
  unpaidDestinationChanges,
} from "~/server/services/payees";
import { createPayoutBatch, payoutPreview } from "~/server/services/payouts";
import { createTestDatabase, ownerOf } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest } from "../helpers/factories";

const AUTH_SECRET = "s".repeat(32);
const BASE_ENV: PayoutProviderEnv = {
  AUTH_SECRET,
  PREVIOUS_AUTH_SECRET: undefined,
  PAYPAL_CLIENT_ID: undefined,
  PAYPAL_CLIENT_SECRET: undefined,
  PAYPAL_WEBHOOK_ID: undefined,
  PAYPAL_MODE: undefined,
  WISE_API_TOKEN: undefined,
  WISE_PROFILE_ID: undefined,
  WISE_SCA_PRIVATE_KEY: undefined,
  WISE_SOURCE_CURRENCY: undefined,
  WISE_MODE: undefined,
};
const NOW = new Date("2026-05-01T10:00:00.000Z");

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function parseJsonBody(init?: RequestInit): Record<string, unknown> {
  if (typeof init?.body !== "string") return {};
  const parsed: unknown = JSON.parse(init.body);
  return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
}

const reject4xxFetch: typeof fetch = async (input) => {
  if (requestUrl(input).endsWith("/v1/oauth2/token")) {
    return Response.json({ access_token: "tok", expires_in: 3600 });
  }
  return Response.json(
    { name: "INSUFFICIENT_FUNDS", message: "Sender does not have sufficient funds" },
    { status: 422 },
  );
};

const flaky500Fetch: typeof fetch = async (input) => {
  if (requestUrl(input).endsWith("/v1/oauth2/token")) {
    return Response.json({ access_token: "tok", expires_in: 3600 });
  }
  return Response.json({ message: "Upstream gateway timeout" }, { status: 504 });
};

type RsaKeyPair = { publicKey: string; privateKey: string };

let cachedWiseWebhookKeys: { keys: RsaKeyPair; sign: (body: string) => string } | null = null;
function wiseWebhookKeys() {
  if (!cachedWiseWebhookKeys) {
    const keys = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const sign = (body: string) => {
      const s = createSign("RSA-SHA256");
      s.update(body, "utf8");
      s.end();
      return s.sign(keys.privateKey, "base64");
    };
    cachedWiseWebhookKeys = { keys, sign };
  }
  return cachedWiseWebhookKeys;
}

let cachedWiseScaKeys: RsaKeyPair | null = null;
function wiseScaKeys(): RsaKeyPair {
  cachedWiseScaKeys ??= generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return cachedWiseScaKeys;
}

describe("PayPal & Wise API payouts and dynamic partner channels", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let programId: string;
  const queued: { name: string; data: unknown }[] = [];
  const jobs: JobSender = {
    send: async (name, data) => {
      queued.push({ name, data });
      return "job";
    },
  };

  async function seedUser(id: string, email: string, role: "owner" | "partner" = "partner") {
    await db
      .insert(users)
      .values({ id, email, name: email.split("@")[0]!, role })
      .onConflictDoNothing();
  }

  async function seedPartnerWithApprovedCommission(opts: {
    userId: string;
    email: string;
    currency: string;
    amount: number;
  }) {
    await seedUser(opts.userId, opts.email);
    const partnerId = await createPartnerForTest(db, programId, {
      name: opts.email.split("@")[0]!,
      email: opts.email,
    });
    await db.update(partners).set({ userId: opts.userId }).where(eq(partners.id, partnerId));
    const referralId = createId("ref");
    await db.insert(referrals).values({
      id: referralId,
      partnerId,
      customerKey: `cus_${createId("t")}`,
      source: "manual",
    });
    const entryId = createId("ent");
    await db.insert(commissionEntries).values({
      id: entryId,
      partnerId,
      programId,
      referralId,
      kind: "earning",
      state: "pending",
      currency: opts.currency,
      amount: opts.amount,
      paymentKey: `pi_${createId("p")}`,
      availableAt: NOW,
    });
    await db
      .update(commissionEntries)
      .set({ state: "approved", approvedAt: NOW })
      .where(eq(commissionEntries.id, entryId));
    return { partnerId, entryId };
  }

  beforeAll(async () => {
    const setup = await createTestDatabase();
    db = setup.db;
    drop = setup.drop;
    await seedUser("usr_owner", "owner@example.com", "owner");
    await db.insert(settings).values({ id: 1, businessName: "Acme SaaS" }).onConflictDoNothing();
    programId = await createProgramForTest(db, {
      name: "Pro",
      destinationUrl: "https://acme.example.com/",
      holdDays: 0,
      webProductIds: [],
    });
  });

  // Money rows from another test (other partners' approved entries, paid payouts,
  // leftover batches) must not leak into this test's batch: reset them per test in one tx.
  beforeEach(async () => {
    queued.length = 0;
    clearPayPalTokenCache();
    await ownerOf(db).transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(
        sql`truncate table payout_provider_configs, payout_provider_events, payouts, payout_batches, commission_entry_events, commission_entries, referrals, payee_details, partners cascade`,
      );
      await tx.delete(users).where(eq(users.role, "partner"));
    });
  });

  afterAll(async () => {
    await drop();
  });

  async function enableWiseOnly() {
    await saveWiseConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      apiToken: "wise-sandbox-token",
      profileId: "998877",
      actorUserId: "usr_owner",
    });
    return getAvailablePayeeMethods(db, BASE_ENV);
  }

  async function enablePayPalOnly() {
    await savePayPalConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      clientId: "pp_client_1234",
      clientSecret: "pp_secret_5678",
      webhookId: "WH-TEST-1",
      actorUserId: "usr_owner",
    });
    return getAvailablePayeeMethods(db, BASE_ENV);
  }

  it("offers every payout method in manual mode when no channel is connected", async () => {
    expect(await getAvailablePayeeMethods(db, BASE_ENV)).toEqual([
      "paypal",
      "wise",
      "bank_transfer",
      "alipay",
      "other",
    ]);
  });

  it("offers only Wise's methods (bank, wise email, alipay) when only Wise is connected", async () => {
    expect(await enableWiseOnly()).toEqual(["bank_transfer", "wise", "alipay"]);
  });

  it("refuses a PayPal payout method server-side when only Wise is connected", async () => {
    await seedUser("usr_filter", "filter@example.com");
    const wiseMethods = await enableWiseOnly();
    await expect(
      savePayeeDetails(
        db,
        AUTH_SECRET,
        "usr_filter",
        { method: "paypal", details: "p@example.com" },
        { allowedMethods: wiseMethods },
      ),
    ).rejects.toMatchObject({ code: "unsupported_payout_method" });
  });

  it("saves a structured EUR IBAN bank card under the Wise-only methods", async () => {
    await seedUser("usr_filter", "filter@example.com");
    const wiseMethods = await enableWiseOnly();
    await savePayeeDetails(
      db,
      AUTH_SECRET,
      "usr_filter",
      {
        method: "bank_transfer",
        details: "",
        structured: {
          kind: "bank_transfer",
          currency: "EUR",
          accountHolderName: "Ada Lovelace",
          iban: "DE89 3704 0044 0532 0130 00",
        },
      },
      { allowedMethods: wiseMethods },
    );
    const savedBank = await getPayeeDetails(db, AUTH_SECRET, "usr_filter");
    expect(savedBank?.method).toBe("bank_transfer");
    expect(savedBank?.details).toContain("EUR IBAN");
    expect(savedBank?.structured).toMatchObject({
      kind: "bank_transfer",
      currency: "EUR",
      iban: "DE89370400440532013000",
    });
  });

  it("saves a structured CNY Alipay account under the Wise-only methods", async () => {
    await seedUser("usr_filter", "filter@example.com");
    const wiseMethods = await enableWiseOnly();
    await savePayeeDetails(
      db,
      AUTH_SECRET,
      "usr_filter",
      {
        method: "alipay",
        details: "",
        structured: {
          kind: "alipay",
          legalNamePinyin: "San Zhang",
          alipayId: "13800138000",
          city: "Shanghai",
          firstLine: "100 Nanjing Road",
          postCode: "200001",
        },
      },
      { allowedMethods: wiseMethods },
    );
    const savedAlipay = await getPayeeDetails(db, AUTH_SECRET, "usr_filter");
    expect(savedAlipay?.method).toBe("alipay");
    // The method is shown next to it ("Alipay (CNY)"), so the summary is the account itself.
    expect(savedAlipay?.details).toBe("13800138000 · San Zhang");
    expect(savedAlipay?.structured).toMatchObject({
      kind: "alipay",
      legalNamePinyin: "San Zhang",
      alipayId: "13800138000",
    });
  });

  it("offers only PayPal when only PayPal is connected (after disconnecting Wise)", async () => {
    await enableWiseOnly();
    await disconnectPayoutProvider(
      { db, env: BASE_ENV, jobs, appUrl: "https://app.example.com", canEdit: true },
      "wise",
      "usr_owner",
    );
    expect(await enablePayPalOnly()).toEqual(["paypal"]);
  });

  it("refuses a Wise payout method server-side when only PayPal is connected", async () => {
    await seedUser("usr_filter", "filter@example.com");
    const paypalMethods = await enablePayPalOnly();
    await expect(
      savePayeeDetails(
        db,
        AUTH_SECRET,
        "usr_filter",
        { method: "wise", details: "w@example.com" },
        { allowedMethods: paypalMethods },
      ),
    ).rejects.toMatchObject({ code: "unsupported_payout_method" });
  });

  it("saves a PayPal payout method when only PayPal is connected", async () => {
    await seedUser("usr_filter", "filter@example.com");
    const paypalMethods = await enablePayPalOnly();
    await savePayeeDetails(
      db,
      AUTH_SECRET,
      "usr_filter",
      { method: "paypal", details: "filter@paypal.example.com" },
      { allowedMethods: paypalMethods },
    );
    expect((await getPayeeDetails(db, AUTH_SECRET, "usr_filter"))?.method).toBe("paypal");
  });

  async function seedPayPalBatch() {
    await savePayPalConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      clientId: "pp_client_live_test",
      clientSecret: "pp_secret_live_test",
      webhookId: "WH-PAYPAL-1",
      actorUserId: "usr_owner",
    });
    const p1 = await seedPartnerWithApprovedCommission({
      userId: "usr_pp_1",
      email: "pp1@example.com",
      currency: "usd",
      amount: 5000,
    });
    const p2 = await seedPartnerWithApprovedCommission({
      userId: "usr_pp_2",
      email: "pp2@example.com",
      currency: "usd",
      amount: 7500,
    });
    await savePayeeDetails(db, AUTH_SECRET, "usr_pp_1", {
      method: "paypal",
      details: "pp1@paypal.example.com",
    });
    await savePayeeDetails(db, AUTH_SECRET, "usr_pp_2", {
      method: "paypal",
      details: "pp2@paypal.example.com",
    });
    const batchId = await createPayoutBatch(db, { actorUserId: "usr_owner", now: NOW });
    const batchRows = await db.select().from(payouts).where(eq(payouts.batchId, batchId!));
    const pay1 = batchRows.find((r) => r.partnerId === p1.partnerId)!;
    const pay2 = batchRows.find((r) => r.partnerId === p2.partnerId)!;
    const state = { oauthCalls: 0, postedItems: [] as unknown[], verifyStatus: "SUCCESS" };
    const mockFetch: typeof fetch = async (input, init) => {
      const url = requestUrl(input);
      if (url.endsWith("/v1/oauth2/token")) {
        state.oauthCalls += 1;
        return Response.json({ access_token: "tok_sandbox_123", expires_in: 3600 });
      }
      if (url.endsWith("/v1/payments/payouts") && init?.method === "POST") {
        const parsed = parseJsonBody(init);
        state.postedItems = Array.isArray(parsed.items) ? parsed.items : [];
        return Response.json(
          { batch_header: { payout_batch_id: "PPBATCH_001", batch_status: "PENDING" } },
          { status: 201 },
        );
      }
      if (url.endsWith("/v1/notifications/verify-webhook-signature")) {
        return Response.json({ verification_status: state.verifyStatus });
      }
      if (url.includes("/v1/payments/payouts/PPBATCH_001")) {
        return Response.json({
          batch_header: { batch_status: "SUCCESS" },
          items: [
            {
              payout_item_id: "PPITEM_2",
              transaction_status: "FAILED",
              payout_item: { sender_item_id: pay2.id },
              errors: { name: "RECEIVER_UNREGISTERED", message: "Receiver account closed" },
            },
          ],
        });
      }
      return new Response("Not found", { status: 404 });
    };
    return { p1, p2, pay1, pay2, batchId: batchId!, state, mockFetch };
  }

  async function submitPayPalBatch(s: Awaited<ReturnType<typeof seedPayPalBatch>>) {
    await testPayoutProviderConnection({ db, env: BASE_ENV, fetch: s.mockFetch }, "paypal");
    return executeBatchViaProvider(
      { db, env: BASE_ENV, jobs, fetch: s.mockFetch, now: () => NOW },
      { batchId: s.batchId, provider: "paypal", actorUserId: "usr_owner" },
    );
  }

  function paypalWebhook(s: Awaited<ReturnType<typeof seedPayPalBatch>>, eventId = "WH-EVT-1") {
    const body = JSON.stringify({
      id: eventId,
      event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
      resource: {
        payout_item_id: "PPITEM_1",
        transaction_id: "PPTX_999",
        transaction_status: "SUCCESS",
        payout_item: { sender_item_id: s.pay1.id },
      },
    });
    const request = () =>
      new Request("https://app.example.com/api/webhooks/payouts/paypal", {
        method: "POST",
        headers: {
          "paypal-transmission-id": "tx-1",
          "paypal-transmission-time": "2026-05-01T10:01:00Z",
          "paypal-cert-url": "https://api.sandbox.paypal.com/cert",
          "paypal-auth-algo": "SHA256withRSA",
          "paypal-transmission-sig": "sig",
        },
        body,
      });
    return { body, request };
  }

  it("caches the PayPal OAuth token across the connection test and the batch submit", async () => {
    const s = await seedPayPalBatch();
    expect(
      (await testPayoutProviderConnection({ db, env: BASE_ENV, fetch: s.mockFetch }, "paypal")).ok,
    ).toBe(true);
    const summary = await executeBatchViaProvider(
      { db, env: BASE_ENV, jobs, fetch: s.mockFetch, now: () => NOW },
      { batchId: s.batchId, provider: "paypal", actorUserId: "usr_owner" },
    );
    expect(summary).toMatchObject({ provider: "paypal", submitted: 2, rejected: 0, uncertain: 0 });
    expect(s.state.oauthCalls).toBe(1);
    expect(s.state.postedItems).toHaveLength(2);
  });

  it("sends nothing to a changed account until the owner confirms that very change", async () => {
    const s = await seedPayPalBatch();
    const [partner] = await db.select().from(partners).where(eq(partners.id, s.pay1.partnerId));
    const userId = partner?.userId ?? "";
    const change = async (details: string, now: Date) => {
      await savePayeeDetails(db, AUTH_SECRET, userId, { method: "paypal", details }, { now });
      return now;
    };
    const send = (changedAt?: Date) =>
      executeBatchViaProvider(
        { db, env: BASE_ENV, jobs, fetch: s.mockFetch, now: () => NOW },
        {
          batchId: s.batchId,
          provider: "paypal",
          actorUserId: "usr_owner",
          ...(changedAt ? { confirmedChanges: [{ payoutId: s.pay1.id, changedAt }] } : {}),
        },
      );
    const seen = await change("second@paypal.example.com", new Date("2026-05-01T08:00:00.000Z"));
    await expect(send()).rejects.toMatchObject({ code: "payout_method_changed", status: 409 });
    // Changed once more after the owner looked.
    const last = await change("third@paypal.example.com", new Date("2026-05-01T09:00:00.000Z"));
    await expect(send(seen)).rejects.toMatchObject({ code: "payout_method_changed" });
    expect(s.state.postedItems).toHaveLength(0);

    expect(await unpaidDestinationChanges(db, [userId])).toEqual(new Map([[userId, last]]));
    expect((await send(last)).submitted).toBe(2);
    // Paid there now: the next payout is an ordinary one.
    expect(await unpaidDestinationChanges(db, [userId])).toEqual(new Map());
  });

  it("does not submit a PayPal batch twice, and keeps it open while payouts are submitted", async () => {
    const s = await seedPayPalBatch();
    await submitPayPalBatch(s);
    const second = await executeBatchViaProvider(
      { db, env: BASE_ENV, jobs, fetch: s.mockFetch, now: () => NOW },
      { batchId: s.batchId, provider: "paypal", actorUserId: "usr_owner" },
    );
    expect(second.submitted).toBe(0);
    const [batch] = await db.select().from(payoutBatches).where(eq(payoutBatches.id, s.batchId));
    expect(batch?.status).toBe("open");
  });

  it("rejects a PayPal webhook whose signature the provider does not confirm", async () => {
    const s = await seedPayPalBatch();
    await submitPayPalBatch(s);
    s.state.verifyStatus = "FAILURE";
    const wh = paypalWebhook(s);
    await expect(
      handleProviderWebhook(
        { db, env: BASE_ENV, jobs, fetch: s.mockFetch },
        { provider: "paypal", request: wh.request(), rawBody: wh.body, now: NOW },
      ),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("marks the payout paid from a valid PayPal webhook and ignores its duplicate", async () => {
    const s = await seedPayPalBatch();
    await submitPayPalBatch(s);
    const wh = paypalWebhook(s);
    const result = await handleProviderWebhook(
      { db, env: BASE_ENV, jobs, fetch: s.mockFetch },
      { provider: "paypal", request: wh.request(), rawBody: wh.body, now: NOW },
    );
    expect(result).toEqual({ status: "processed", payoutId: s.pay1.id });
    const dup = await handleProviderWebhook(
      { db, env: BASE_ENV, jobs, fetch: s.mockFetch },
      { provider: "paypal", request: wh.request(), rawBody: wh.body, now: NOW },
    );
    expect(dup.status).toBe("duplicate");
    const [pay1After] = await db.select().from(payouts).where(eq(payouts.id, s.pay1.id));
    expect(pay1After).toMatchObject({
      status: "paid",
      reference: "PPTX_999",
      providerPayoutId: "PPITEM_1",
      providerStatus: "SUCCESS",
    });
    const [entry] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.id, s.p1.entryId));
    expect(entry?.state).toBe("paid");
  });

  it("reconciles a failed PayPal payout, releases its commission and completes the batch", async () => {
    const s = await seedPayPalBatch();
    await submitPayPalBatch(s);
    const wh = paypalWebhook(s);
    await handleProviderWebhook(
      { db, env: BASE_ENV, jobs, fetch: s.mockFetch },
      { provider: "paypal", request: wh.request(), rawBody: wh.body, now: NOW },
    );
    const syncRes = await syncSubmittedPayouts(
      { db, env: BASE_ENV, jobs, fetch: s.mockFetch },
      { now: NOW },
    );
    expect(syncRes).toMatchObject({ checked: 1, paid: 0, failed: 1, errors: 0 });
    const [pay2After] = await db.select().from(payouts).where(eq(payouts.id, s.pay2.id));
    expect(pay2After?.status).toBe("failed");
    expect(pay2After?.error).toContain("Receiver account closed");
    expect((await payoutPreview(db)).ready.map((r) => r.partnerId)).toContain(s.p2.partnerId);
    const [batch] = await db.select().from(payoutBatches).where(eq(payoutBatches.id, s.batchId));
    expect(batch?.status).toBe("completed");
  });

  it("reverts a payout to pending on a deterministic PayPal 4xx rejection", async () => {
    const s = await seedPayPalBatch();
    // Narrow the batch to a single payout by failing pay2's partner out of the batch is not
    // possible; instead assert on the single retry payout created by a fresh batch below.
    const rejected = await executeBatchViaProvider(
      { db, env: BASE_ENV, jobs, fetch: reject4xxFetch, now: () => NOW },
      { batchId: s.batchId, provider: "paypal", actorUserId: "usr_owner" },
    );
    expect(rejected.rejected).toBe(2);
    const rows = await db.select().from(payouts).where(eq(payouts.batchId, s.batchId));
    expect(rows.every((r) => r.status === "pending")).toBe(true);
  });

  it("keeps a payout submitted (never pending) when PayPal answers 5xx ambiguously", async () => {
    const s = await seedPayPalBatch();
    const uncertain = await executeBatchViaProvider(
      { db, env: BASE_ENV, jobs, fetch: flaky500Fetch, now: () => NOW },
      { batchId: s.batchId, provider: "paypal", actorUserId: "usr_owner" },
    );
    expect(uncertain.uncertain).toBe(2);
    const rows = await db.select().from(payouts).where(eq(payouts.batchId, s.batchId));
    expect(rows.every((r) => r.status === "submitted")).toBe(true);
  });

  async function seedWiseBatch() {
    const scaKeys = wiseScaKeys();
    const scaPublicKey = scaKeys.publicKey.trim();
    await saveWiseConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      apiToken: "wise_tok_sandbox_9999",
      profileId: "445566",
      scaPrivateKeyPem: scaKeys.privateKey.trim(),
      scaPublicKeyPem: scaPublicKey,
      actorUserId: "usr_owner",
    });
    const bankPartner = await seedPartnerWithApprovedCommission({
      userId: "usr_wise_bank",
      email: "eurbank@example.com",
      currency: "eur",
      amount: 12000,
    });
    const alipayPartner = await seedPartnerWithApprovedCommission({
      userId: "usr_wise_alipay",
      email: "alipay@example.com",
      currency: "usd",
      amount: 8000,
    });
    const emailPartner = await seedPartnerWithApprovedCommission({
      userId: "usr_wise_email",
      email: "wiseuser@example.com",
      currency: "usd",
      amount: 4500,
    });
    await savePayeeDetails(db, AUTH_SECRET, "usr_wise_bank", {
      method: "bank_transfer",
      details: "",
      structured: {
        kind: "bank_transfer",
        currency: "EUR",
        accountHolderName: "Marie Curie",
        iban: "FR7630006000011234567890189",
      },
    });
    await savePayeeDetails(db, AUTH_SECRET, "usr_wise_alipay", {
      method: "alipay",
      details: "",
      structured: {
        kind: "alipay",
        legalNamePinyin: "Wei Li",
        alipayId: "13900139000",
        city: "Beijing",
        firstLine: "1 Chang An Ave",
        postCode: "100006",
      },
    });
    await savePayeeDetails(db, AUTH_SECRET, "usr_wise_email", {
      method: "wise",
      details: "wiseuser@wise.example.com",
    });
    const batchId = await createPayoutBatch(db, { actorUserId: "usr_owner", now: NOW });
    const rows = await db.select().from(payouts).where(eq(payouts.batchId, batchId!));
    const state = {
      nextTransferId: 7000,
      createdRecipients: [] as Record<string, unknown>[],
      createdTransfers: [] as { id: number; customerTransactionId: string; quoteUuid: string }[],
      scaChallengesIssued: 0,
      scaSignaturesVerified: 0,
    };
    const mockWiseFetch: typeof fetch = async (input, init) => {
      const url = requestUrl(input);
      if (url.endsWith("/v2/profiles")) {
        return Response.json([{ id: 445566, type: "business", details: { name: "Acme LLC" } }]);
      }
      if (url.includes("/v4/profiles/445566/balances")) {
        return Response.json([
          { currency: "USD", amount: { value: 2500.5, currency: "USD" } },
          { currency: "EUR", amount: { value: 1000, currency: "EUR" } },
        ]);
      }
      if (url.endsWith("/v3/profiles/445566/quotes")) {
        return Response.json({ id: `q_${state.createdRecipients.length + 1}` });
      }
      if (url.endsWith("/v1/accounts")) {
        const body = parseJsonBody(init);
        state.createdRecipients.push(body);
        return Response.json({ id: 300 + state.createdRecipients.length });
      }
      if (url.endsWith("/v1/transfers") && init?.method === "POST") {
        const body = parseJsonBody(init);
        state.nextTransferId += 1;
        state.createdTransfers.push({
          id: state.nextTransferId,
          customerTransactionId:
            typeof body.customerTransactionId === "string" ? body.customerTransactionId : "",
          quoteUuid: typeof body.quoteUuid === "string" ? body.quoteUuid : "",
        });
        return Response.json({ id: state.nextTransferId, status: "incoming_payment_waiting" });
      }
      if (url.includes("/payments") && init?.method === "POST") {
        const headers = new Headers(init.headers);
        const ott = headers.get("x-2fa-approval");
        const sig = headers.get("x-signature");
        if (!ott || !sig) {
          state.scaChallengesIssued += 1;
          return new Response(JSON.stringify({ error: "forbidden" }), {
            status: 403,
            headers: {
              "Content-Type": "application/json",
              "x-2fa-approval": `ott-${state.scaChallengesIssued}`,
              "x-2fa-approval-result": "REJECTED",
            },
          });
        }
        const verifier = createVerify("RSA-SHA256");
        verifier.update(ott, "utf8");
        verifier.end();
        if (verifier.verify(scaPublicKey, sig, "base64")) {
          state.scaSignaturesVerified += 1;
        }
        return Response.json({ type: "BALANCE", status: "COMPLETED" });
      }
      if (url.includes(`/v1/transfers/`)) {
        const id = url.split("/").pop();
        return Response.json({ id: Number(id), status: "outgoing_payment_sent" });
      }
      return new Response("Not found", { status: 404 });
    };
    return {
      scaPublicKey,
      bankPartner,
      alipayPartner,
      emailPartner,
      batchId: batchId!,
      bankPayout: rows.find((r) => r.partnerId === bankPartner.partnerId)!,
      alipayPayout: rows.find((r) => r.partnerId === alipayPartner.partnerId)!,
      emailPayout: rows.find((r) => r.partnerId === emailPartner.partnerId)!,
      state,
      mockWiseFetch,
    };
  }

  async function submitWiseBatch(s: Awaited<ReturnType<typeof seedWiseBatch>>) {
    const exec = await executeBatchViaProvider(
      { db, env: BASE_ENV, jobs, fetch: s.mockWiseFetch, now: () => NOW },
      { batchId: s.batchId, provider: "wise", actorUserId: "usr_owner" },
    );
    const [bankSubmitted] = await db.select().from(payouts).where(eq(payouts.id, s.bankPayout.id));
    const [alipaySubmitted] = await db
      .select()
      .from(payouts)
      .where(eq(payouts.id, s.alipayPayout.id));
    return { exec, bankSubmitted, alipaySubmitted };
  }

  async function wiseWebhookDeps(s: Awaited<ReturnType<typeof seedWiseBatch>>) {
    const { keys } = wiseWebhookKeys();
    return {
      deps: {
        db,
        env: BASE_ENV,
        jobs,
        fetch: s.mockWiseFetch,
        clientFactory: async () =>
          createWisePayoutClient(await readWiseConfig(db, BASE_ENV), {
            fetch: s.mockWiseFetch,
            webhookPublicKeyPem: keys.publicKey,
          }),
      },
      keys,
    };
  }

  it("generates and stores a Wise SCA key pair", async () => {
    await saveWiseConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      apiToken: "wise_tok_sandbox_9999",
      profileId: "445566",
      actorUserId: "usr_owner",
    });
    const { publicKeyPem } = await generateAndSaveWiseScaKey(db, BASE_ENV, "usr_owner");
    const saved = await readWiseConfig(db, BASE_ENV);
    expect(saved.scaPrivateKeyPem).toContain("BEGIN PRIVATE KEY");
    expect(saved.scaPublicKeyPem).toBe(publicKeyPem);
  });

  it("reports the Wise business profile and balances on connection test", async () => {
    const s = await seedWiseBatch();
    const conn = await testPayoutProviderConnection(
      { db, env: BASE_ENV, fetch: s.mockWiseFetch },
      "wise",
    );
    expect(conn.ok).toBe(true);
    expect(conn.profiles?.[0]?.id).toBe("445566");
    expect(conn.balances).toEqual([
      { currency: "usd", amountMinor: 250050 },
      { currency: "eur", amountMinor: 100000 },
    ]);
  });

  it("submits all three Wise payout kinds with verified SCA signatures", async () => {
    const s = await seedWiseBatch();
    const { exec, bankSubmitted, alipaySubmitted } = await submitWiseBatch(s);
    expect(exec).toMatchObject({ provider: "wise", submitted: 3, rejected: 0, uncertain: 0 });
    expect(s.state.scaChallengesIssued).toBe(3);
    expect(s.state.scaSignaturesVerified).toBe(3);
    expect(
      s.state.createdRecipients
        .map((r) => (typeof r.type === "string" ? r.type : ""))
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(["chinese_alipay", "email", "iban"]);
    expect(s.state.createdTransfers.map((t) => t.customerTransactionId)).toContain(
      payoutIdToWiseUuid(s.bankPayout.id),
    );
    expect(s.state.createdTransfers.map((t) => t.customerTransactionId)).toContain(
      payoutIdToWiseUuid(s.alipayPayout.id),
    );
    expect(bankSubmitted?.providerPayoutId).toBeTruthy();
    expect(alipaySubmitted?.providerPayoutId).toBeTruthy();
  });

  it("tells the owner to pay in Wise when Wise refuses API payment, until the transfer moves on", async () => {
    const s = await seedWiseBatch();
    let transferStatus = "incoming_payment_waiting";
    const refusing: typeof fetch = async (input, init) => {
      const url = requestUrl(input);
      if (url.includes("/payments")) {
        return Response.json(
          { error: "forbidden" },
          {
            status: 403,
            headers: { "x-2fa-approval": "ott", "x-2fa-approval-result": "REJECTED" },
          },
        );
      }
      if (url.includes("/v1/transfers/")) {
        return Response.json({ id: Number(url.split("/").pop()), status: transferStatus });
      }
      return s.mockWiseFetch(input, init);
    };
    const deps = { db, env: BASE_ENV, jobs, fetch: refusing, now: () => NOW };
    const exec = await executeBatchViaProvider(deps, {
      batchId: s.batchId,
      provider: "wise",
      actorUserId: "usr_owner",
    });
    expect(exec).toMatchObject({ submitted: 0, rejected: 0, uncertain: 3 });

    const payout = async () =>
      (await db.select().from(payouts).where(eq(payouts.id, s.bankPayout.id)))[0]!;
    const partnerSees = async () =>
      (await membershipPayouts(db, s.bankPartner.partnerId, NOW)).payouts[0]!;
    expect(await payout()).toMatchObject({ status: "submitted", error: WISE_PAY_BY_HAND });
    // The note is for the owner, not the partner.
    expect(await partnerSees()).toMatchObject({ status: "submitted", error: null });

    await syncSubmittedPayouts(deps);
    expect((await payout()).error).toBe(WISE_PAY_BY_HAND);

    // The owner paid in Wise.
    transferStatus = "processing";
    await syncSubmittedPayouts(deps);
    expect(await payout()).toMatchObject({ status: "submitted", error: null });
    transferStatus = "outgoing_payment_sent";
    await syncSubmittedPayouts(deps);
    expect(await payout()).toMatchObject({ status: "paid", error: null });
  });

  it("rejects a Wise webhook with an invalid signature", async () => {
    const s = await seedWiseBatch();
    const { bankSubmitted } = await submitWiseBatch(s);
    const { deps } = await wiseWebhookDeps(s);
    const sentBody = JSON.stringify({
      event_type: "transfers#state-change",
      data: {
        resource: { id: Number(bankSubmitted!.providerPayoutId), type: "transfer" },
        current_state: "outgoing_payment_sent",
      },
    });
    const badReq = new Request("https://app.example.com/api/webhooks/payouts/wise", {
      method: "POST",
      headers: { "x-delivery-id": "del-bad", "x-signature-sha256": "invalid-sig" },
      body: sentBody,
    });
    await expect(
      handleProviderWebhook(deps, {
        provider: "wise",
        request: badReq,
        rawBody: sentBody,
        now: NOW,
      }),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("marks a Wise bank payout paid from a signed outgoing_payment_sent webhook", async () => {
    const s = await seedWiseBatch();
    const { bankSubmitted } = await submitWiseBatch(s);
    const { deps, keys } = await wiseWebhookDeps(s);
    const body = JSON.stringify({
      event_type: "transfers#state-change",
      data: {
        resource: { id: Number(bankSubmitted!.providerPayoutId), type: "transfer" },
        current_state: "outgoing_payment_sent",
      },
    });
    const signer = createSign("RSA-SHA256");
    signer.update(body, "utf8");
    signer.end();
    const signature = signer.sign(keys.privateKey, "base64");
    const req = new Request("https://app.example.com/api/webhooks/payouts/wise", {
      method: "POST",
      headers: { "x-delivery-id": "del-bank-paid", "x-signature-sha256": signature },
      body,
    });
    const res = await handleProviderWebhook(deps, {
      provider: "wise",
      request: req,
      rawBody: body,
      now: NOW,
    });
    expect(res).toEqual({ status: "processed", payoutId: s.bankPayout.id });
    expect(
      (await db.select().from(payouts).where(eq(payouts.id, s.bankPayout.id)))[0],
    ).toMatchObject({ status: "paid", reference: `wise:${bankSubmitted!.providerPayoutId}` });
  });

  it("fails a bounced Wise Alipay payout from its webhook and releases the commission", async () => {
    const s = await seedWiseBatch();
    const { alipaySubmitted } = await submitWiseBatch(s);
    const { deps, keys } = await wiseWebhookDeps(s);
    const body = JSON.stringify({
      event_type: "transfers#state-change",
      data: {
        resource: { id: Number(alipaySubmitted!.providerPayoutId), type: "transfer" },
        current_state: "bounced_back",
      },
    });
    const signer = createSign("RSA-SHA256");
    signer.update(body, "utf8");
    signer.end();
    const req = new Request("https://app.example.com/api/webhooks/payouts/wise", {
      method: "POST",
      headers: {
        "x-delivery-id": "del-alipay-bounced",
        "x-signature-sha256": signer.sign(keys.privateKey, "base64"),
      },
      body,
    });
    const res = await handleProviderWebhook(deps, {
      provider: "wise",
      request: req,
      rawBody: body,
      now: NOW,
    });
    expect(res).toEqual({ status: "processed", payoutId: s.alipayPayout.id });
    expect(
      (await db.select().from(payouts).where(eq(payouts.id, s.alipayPayout.id)))[0]?.status,
    ).toBe("failed");
    expect((await payoutPreview(db)).ready.map((r) => r.partnerId)).toContain(
      s.alipayPartner.partnerId,
    );
  });

  it("syncs the remaining Wise email payout to paid and completes the batch", async () => {
    const s = await seedWiseBatch();
    const { bankSubmitted, alipaySubmitted } = await submitWiseBatch(s);
    const { deps, keys } = await wiseWebhookDeps(s);
    for (const [payoutRow, stateValue, deliveryId] of [
      [bankSubmitted!, "outgoing_payment_sent", "del-bank-paid"],
      [alipaySubmitted!, "bounced_back", "del-alipay-bounced"],
    ] as const) {
      const body = JSON.stringify({
        event_type: "transfers#state-change",
        data: {
          resource: { id: Number(payoutRow.providerPayoutId), type: "transfer" },
          current_state: stateValue,
        },
      });
      const signer = createSign("RSA-SHA256");
      signer.update(body, "utf8");
      signer.end();
      const req = new Request("https://app.example.com/api/webhooks/payouts/wise", {
        method: "POST",
        headers: {
          "x-delivery-id": deliveryId,
          "x-signature-sha256": signer.sign(keys.privateKey, "base64"),
        },
        body,
      });
      await handleProviderWebhook(deps, {
        provider: "wise",
        request: req,
        rawBody: body,
        now: NOW,
      });
    }
    const syncEmail = await syncSubmittedPayouts(
      { db, env: BASE_ENV, jobs, fetch: s.mockWiseFetch },
      { payoutId: s.emailPayout.id, now: NOW },
    );
    expect(syncEmail).toMatchObject({ checked: 1, paid: 1, failed: 0, errors: 0 });
    expect(
      (await db.select().from(payouts).where(eq(payouts.id, s.emailPayout.id)))[0]?.status,
    ).toBe("paid");
    const [batchFinal] = await db
      .select()
      .from(payoutBatches)
      .where(eq(payoutBatches.id, s.batchId));
    expect(batchFinal?.status).toBe("completed");
  });
});
