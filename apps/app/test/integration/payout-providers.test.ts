import { createSign, createVerify, generateKeyPairSync } from "node:crypto";
import { createId } from "@betterrewards/core";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  commissionEntries,
  commissionEntryEvents,
  partners,
  payeeDetails,
  payoutBatches,
  payoutProviderConfigs,
  payoutProviderEvents,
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
import { getPayeeDetails, savePayeeDetails } from "~/server/services/payees";
import { createPayoutBatch, payoutPreview } from "~/server/services/payouts";
import { createTestDatabase } from "../helpers/test-db";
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
  // leftover batches) must not leak into this test's batch: reset them per test.
  beforeEach(async () => {
    queued.length = 0;
    clearPayPalTokenCache();
    await db.delete(payoutProviderConfigs);
    await db.delete(payoutProviderEvents);
    await db.delete(payouts);
    await db.delete(payoutBatches);
    // Entries are append-only; disable their guards to reset between tests.
    const triggers = await db.execute<{ tgname: string; relname: string }>(
      sql`select tgname, c.relname from pg_trigger tg join pg_class c on c.oid = tg.tgrelid where c.relname in ('commission_entries', 'commission_entry_events') and not tg.tgisinternal`,
    );
    for (const { tgname, relname } of triggers.rows) {
      await db.execute(sql.raw(`alter table "${relname}" disable trigger "${tgname}"`));
    }
    try {
      await db.delete(commissionEntryEvents);
      await db.delete(commissionEntries);
    } finally {
      for (const { tgname, relname } of triggers.rows) {
        await db.execute(sql.raw(`alter table "${relname}" enable trigger "${tgname}"`));
      }
    }
    await db.delete(referrals);
    await db.delete(payeeDetails);
    await db.delete(partners);
    await db.delete(users).where(eq(users.role, "partner"));
  });

  afterAll(async () => {
    await drop();
  });

  it("filters partner payout methods based on owner's enabled channels and enforces them server-side", async () => {
    await seedUser("usr_filter", "filter@example.com");

    // 1. Neither connected (manual mode) -> all methods available
    expect(await getAvailablePayeeMethods(db, BASE_ENV)).toEqual([
      "paypal",
      "wise",
      "bank_transfer",
      "alipay",
      "other",
    ]);

    // 2. Owner enables ONLY Wise -> bank_transfer (non-Wise card), wise email, and alipay
    await saveWiseConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      apiToken: "wise-sandbox-token",
      profileId: "998877",
      actorUserId: "usr_owner",
    });
    const wiseMethods = await getAvailablePayeeMethods(db, BASE_ENV);
    expect(wiseMethods).toEqual(["bank_transfer", "wise", "alipay"]);

    // Partner cannot save PayPal when only Wise is connected
    await expect(
      savePayeeDetails(
        db,
        AUTH_SECRET,
        "usr_filter",
        { method: "paypal", details: "p@example.com" },
        { allowedMethods: wiseMethods },
      ),
    ).rejects.toMatchObject({ code: "unsupported_payout_method" });

    // Partner CAN save structured EUR IBAN bank card (no Wise account needed!)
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

    // Partner CAN save structured CNY Alipay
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

    // 3. Owner disconnects Wise and enables ONLY PayPal -> only paypal available
    await disconnectPayoutProvider(
      { db, env: BASE_ENV, jobs, appUrl: "https://app.example.com", canEdit: true },
      "wise",
      "usr_owner",
    );
    await savePayPalConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      clientId: "pp_client_1234",
      clientSecret: "pp_secret_5678",
      webhookId: "WH-TEST-1",
      actorUserId: "usr_owner",
    });
    const paypalMethods = await getAvailablePayeeMethods(db, BASE_ENV);
    expect(paypalMethods).toEqual(["paypal"]);

    await expect(
      savePayeeDetails(
        db,
        AUTH_SECRET,
        "usr_filter",
        { method: "wise", details: "w@example.com" },
        { allowedMethods: paypalMethods },
      ),
    ).rejects.toMatchObject({ code: "unsupported_payout_method" });

    await savePayeeDetails(
      db,
      AUTH_SECRET,
      "usr_filter",
      { method: "paypal", details: "filter@paypal.example.com" },
      { allowedMethods: paypalMethods },
    );
    expect((await getPayeeDetails(db, AUTH_SECRET, "usr_filter"))?.method).toBe("paypal");
  });

  it("executes PayPal Payouts API end-to-end (OAuth cache, submit, webhook paid, sync failed, uncertain safety)", async () => {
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
    expect(batchId).not.toBeNull();
    const batchRows = await db.select().from(payouts).where(eq(payouts.batchId, batchId!));
    const pay1 = batchRows.find((r) => r.partnerId === p1.partnerId)!;
    const pay2 = batchRows.find((r) => r.partnerId === p2.partnerId)!;

    let oauthCalls = 0;
    let postedItems: unknown[] = [];
    let verifyStatus = "SUCCESS";

    const mockFetch: typeof fetch = async (input, init) => {
      const url = requestUrl(input);
      if (url.endsWith("/v1/oauth2/token")) {
        oauthCalls += 1;
        return Response.json({ access_token: "tok_sandbox_123", expires_in: 3600 });
      }
      if (url.endsWith("/v1/payments/payouts") && init?.method === "POST") {
        const parsed = parseJsonBody(init);
        postedItems = Array.isArray(parsed.items) ? parsed.items : [];
        return Response.json(
          { batch_header: { payout_batch_id: "PPBATCH_001", batch_status: "PENDING" } },
          { status: 201 },
        );
      }
      if (url.endsWith("/v1/notifications/verify-webhook-signature")) {
        return Response.json({ verification_status: verifyStatus });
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

    // Connection test caches OAuth token
    const testRes = await testPayoutProviderConnection(
      { db, env: BASE_ENV, fetch: mockFetch },
      "paypal",
    );
    expect(testRes.ok).toBe(true);

    // Submit batch via PayPal
    const summary = await executeBatchViaProvider(
      { db, env: BASE_ENV, jobs, fetch: mockFetch, now: () => NOW },
      { batchId: batchId!, provider: "paypal", actorUserId: "usr_owner" },
    );
    expect(summary).toMatchObject({ provider: "paypal", submitted: 2, rejected: 0, uncertain: 0 });
    expect(oauthCalls).toBe(1); // OAuth token reused from cache!
    expect(postedItems).toHaveLength(2);

    // Second submit attempt is a no-op (cannot double-pay submitted rows)
    const secondAttempt = await executeBatchViaProvider(
      { db, env: BASE_ENV, jobs, fetch: mockFetch, now: () => NOW },
      { batchId: batchId!, provider: "paypal", actorUserId: "usr_owner" },
    );
    expect(secondAttempt.submitted).toBe(0);

    // Batch must stay open while payouts are submitted
    const [batchMid] = await db.select().from(payoutBatches).where(eq(payoutBatches.id, batchId!));
    expect(batchMid?.status).toBe("open");

    // Forged PayPal webhook signature rejected
    verifyStatus = "FAILURE";
    const webhookBody = JSON.stringify({
      id: "WH-EVT-1",
      event_type: "PAYMENT.PAYOUTS-ITEM.SUCCEEDED",
      resource: {
        payout_item_id: "PPITEM_1",
        transaction_id: "PPTX_999",
        transaction_status: "SUCCESS",
        payout_item: { sender_item_id: pay1.id },
      },
    });
    const makePpReq = () =>
      new Request("https://app.example.com/api/webhooks/payouts/paypal", {
        method: "POST",
        headers: {
          "paypal-transmission-id": "tx-1",
          "paypal-transmission-time": "2026-05-01T10:01:00Z",
          "paypal-cert-url": "https://api.sandbox.paypal.com/cert",
          "paypal-auth-algo": "SHA256withRSA",
          "paypal-transmission-sig": "sig",
        },
        body: webhookBody,
      });

    await expect(
      handleProviderWebhook(
        { db, env: BASE_ENV, jobs, fetch: mockFetch },
        { provider: "paypal", request: makePpReq(), rawBody: webhookBody, now: NOW },
      ),
    ).rejects.toMatchObject({ status: 401 });

    // Valid PayPal webhook transitions pay1 -> paid + queues payout.confirmed & email
    verifyStatus = "SUCCESS";
    const whResult = await handleProviderWebhook(
      { db, env: BASE_ENV, jobs, fetch: mockFetch },
      { provider: "paypal", request: makePpReq(), rawBody: webhookBody, now: NOW },
    );
    expect(whResult).toEqual({ status: "processed", payoutId: pay1.id });

    // Duplicate webhook is ignored cleanly
    const dupResult = await handleProviderWebhook(
      { db, env: BASE_ENV, jobs, fetch: mockFetch },
      { provider: "paypal", request: makePpReq(), rawBody: webhookBody, now: NOW },
    );
    expect(dupResult.status).toBe("duplicate");

    const [pay1After] = await db.select().from(payouts).where(eq(payouts.id, pay1.id));
    expect(pay1After).toMatchObject({
      status: "paid",
      reference: "PPTX_999",
      providerPayoutId: "PPITEM_1",
      providerStatus: "SUCCESS",
    });
    const [entry1After] = await db
      .select()
      .from(commissionEntries)
      .where(eq(commissionEntries.id, p1.entryId));
    expect(entry1After?.state).toBe("paid");

    // Background sync reconciles pay2 -> failed and releases p2's commission back to payable preview
    const syncRes = await syncSubmittedPayouts(
      { db, env: BASE_ENV, jobs, fetch: mockFetch },
      { now: NOW },
    );
    expect(syncRes).toMatchObject({ checked: 1, paid: 0, failed: 1, errors: 0 });
    const [pay2After] = await db.select().from(payouts).where(eq(payouts.id, pay2.id));
    expect(pay2After?.status).toBe("failed");
    expect(pay2After?.error).toContain("Receiver account closed");
    expect((await payoutPreview(db)).ready.map((r) => r.partnerId)).toContain(p2.partnerId);

    // Batch is now completed because no pending or submitted payouts remain
    const [batchDone] = await db.select().from(payoutBatches).where(eq(payoutBatches.id, batchId!));
    expect(batchDone?.status).toBe("completed");

    // Verify safety invariant: network 5xx keeps payout `submitted` (never reverts to `pending`),
    // while deterministic 4xx reverts to `pending`.
    const batch2 = await createPayoutBatch(db, { actorUserId: "usr_owner", now: NOW });
    expect(batch2).not.toBeNull();
    const [payRetry] = await db.select().from(payouts).where(eq(payouts.batchId, batch2!));

    const rejSummary = await executeBatchViaProvider(
      { db, env: BASE_ENV, jobs, fetch: reject4xxFetch, now: () => NOW },
      { batchId: batch2!, provider: "paypal", actorUserId: "usr_owner" },
    );
    expect(rejSummary.rejected).toBe(1);
    expect((await db.select().from(payouts).where(eq(payouts.id, payRetry!.id)))[0]?.status).toBe(
      "pending",
    );

    const uncSummary = await executeBatchViaProvider(
      { db, env: BASE_ENV, jobs, fetch: flaky500Fetch, now: () => NOW },
      { batchId: batch2!, provider: "paypal", actorUserId: "usr_owner" },
    );
    expect(uncSummary.uncertain).toBe(1);
    expect((await db.select().from(payouts).where(eq(payouts.id, payRetry!.id)))[0]?.status).toBe(
      "submitted",
    );
  });

  it("executes Wise Business API for non-Wise bank card, CNY Alipay, and Wise email with RSA SCA & RSA webhook", async () => {
    await saveWiseConfig(db, BASE_ENV, {
      enabled: true,
      mode: "sandbox",
      apiToken: "wise_tok_sandbox_9999",
      profileId: "445566",
      actorUserId: "usr_owner",
    });
    const { publicKeyPem: scaPublicKey } = await generateAndSaveWiseScaKey(
      db,
      BASE_ENV,
      "usr_owner",
    );
    const savedWise = await readWiseConfig(db, BASE_ENV);
    expect(savedWise.scaPrivateKeyPem).toContain("BEGIN PRIVATE KEY");
    expect(savedWise.scaPublicKeyPem).toBe(scaPublicKey);

    // 3 partners: (1) Non-Wise EUR IBAN bank card, (2) Non-Wise CNY Alipay, (3) Wise email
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
    expect(batchId).not.toBeNull();
    const rows = await db.select().from(payouts).where(eq(payouts.batchId, batchId!));
    const bankPayout = rows.find((r) => r.partnerId === bankPartner.partnerId)!;
    const alipayPayout = rows.find((r) => r.partnerId === alipayPartner.partnerId)!;
    const emailPayout = rows.find((r) => r.partnerId === emailPartner.partnerId)!;

    let nextTransferId = 7000;
    const createdRecipients: Record<string, unknown>[] = [];
    const createdTransfers: { id: number; customerTransactionId: string; quoteUuid: string }[] = [];
    let scaChallengesIssued = 0;
    let scaSignaturesVerified = 0;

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
        return Response.json({ id: `q_${createdRecipients.length + 1}` });
      }
      if (url.endsWith("/v1/accounts")) {
        const body = parseJsonBody(init);
        createdRecipients.push(body);
        return Response.json({ id: 300 + createdRecipients.length });
      }
      if (url.endsWith("/v1/transfers") && init?.method === "POST") {
        const body = parseJsonBody(init);
        nextTransferId += 1;
        createdTransfers.push({
          id: nextTransferId,
          customerTransactionId:
            typeof body.customerTransactionId === "string" ? body.customerTransactionId : "",
          quoteUuid: typeof body.quoteUuid === "string" ? body.quoteUuid : "",
        });
        return Response.json({ id: nextTransferId, status: "incoming_payment_waiting" });
      }
      if (url.includes("/payments") && init?.method === "POST") {
        const headers = new Headers(init.headers);
        const ott = headers.get("x-2fa-approval");
        const sig = headers.get("x-signature");
        if (!ott || !sig) {
          scaChallengesIssued += 1;
          return new Response(JSON.stringify({ error: "forbidden" }), {
            status: 403,
            headers: {
              "Content-Type": "application/json",
              "x-2fa-approval": `ott-${scaChallengesIssued}`,
              "x-2fa-approval-result": "REJECTED",
            },
          });
        }
        // Verify the RSA-SHA256 SCA signature using the public key generated for Wise!
        const verifier = createVerify("RSA-SHA256");
        verifier.update(ott, "utf8");
        verifier.end();
        if (verifier.verify(scaPublicKey, sig, "base64")) {
          scaSignaturesVerified += 1;
        }
        return Response.json({ type: "BALANCE", status: "COMPLETED" });
      }
      if (url.includes(`/v1/transfers/`)) {
        const id = url.split("/").pop();
        return Response.json({ id: Number(id), status: "outgoing_payment_sent" });
      }
      return new Response("Not found", { status: 404 });
    };

    // Test connection returns business profile & balances
    const conn = await testPayoutProviderConnection(
      { db, env: BASE_ENV, fetch: mockWiseFetch },
      "wise",
    );
    expect(conn.ok).toBe(true);
    expect(conn.profiles?.[0]?.id).toBe("445566");
    expect(conn.balances).toEqual([
      { currency: "usd", amountMinor: 250050 },
      { currency: "eur", amountMinor: 100000 },
    ]);

    // Execute Wise batch -> all 3 payouts submitted with SCA signed & verified!
    const exec = await executeBatchViaProvider(
      { db, env: BASE_ENV, jobs, fetch: mockWiseFetch, now: () => NOW },
      { batchId: batchId!, provider: "wise", actorUserId: "usr_owner" },
    );
    expect(exec).toMatchObject({ provider: "wise", submitted: 3, rejected: 0, uncertain: 0 });
    expect(scaChallengesIssued).toBe(3);
    expect(scaSignaturesVerified).toBe(3);
    expect(
      createdRecipients
        .map((r) => (typeof r.type === "string" ? r.type : ""))
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(["chinese_alipay", "email", "iban"]);
    expect(createdTransfers.map((t) => t.customerTransactionId)).toContain(
      payoutIdToWiseUuid(bankPayout.id),
    );
    expect(createdTransfers.map((t) => t.customerTransactionId)).toContain(
      payoutIdToWiseUuid(alipayPayout.id),
    );

    const [bankSubmitted] = await db.select().from(payouts).where(eq(payouts.id, bankPayout.id));
    const [alipaySubmitted] = await db
      .select()
      .from(payouts)
      .where(eq(payouts.id, alipayPayout.id));
    expect(bankSubmitted?.providerPayoutId).toBeTruthy();
    expect(alipaySubmitted?.providerPayoutId).toBeTruthy();

    // Generate RSA key pair to simulate Wise's webhook signing key
    const wiseWebhookKeys = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const signWiseWebhook = (body: string) => {
      const s = createSign("RSA-SHA256");
      s.update(body, "utf8");
      s.end();
      return s.sign(wiseWebhookKeys.privateKey, "base64");
    };

    // 1. Bank card transfer webhook: outgoing_payment_sent -> paid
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
    const wiseWebhookDeps = {
      db,
      env: BASE_ENV,
      jobs,
      fetch: mockWiseFetch,
      clientFactory: async () =>
        createWisePayoutClient(await readWiseConfig(db, BASE_ENV), {
          fetch: mockWiseFetch,
          webhookPublicKeyPem: wiseWebhookKeys.publicKey,
        }),
    };
    await expect(
      handleProviderWebhook(wiseWebhookDeps, {
        provider: "wise",
        request: badReq,
        rawBody: sentBody,
        now: NOW,
      }),
    ).rejects.toMatchObject({ status: 401 });

    const sentReq = new Request("https://app.example.com/api/webhooks/payouts/wise", {
      method: "POST",
      headers: {
        "x-delivery-id": "del-bank-paid",
        "x-signature-sha256": signWiseWebhook(sentBody),
      },
      body: sentBody,
    });
    const sentRes = await handleProviderWebhook(wiseWebhookDeps, {
      provider: "wise",
      request: sentReq,
      rawBody: sentBody,
      now: NOW,
    });
    expect(sentRes).toEqual({ status: "processed", payoutId: bankPayout.id });
    expect((await db.select().from(payouts).where(eq(payouts.id, bankPayout.id)))[0]).toMatchObject(
      { status: "paid", reference: `wise:${bankSubmitted!.providerPayoutId}` },
    );

    // 2. Alipay transfer webhook: bounced_back -> failed & commission released
    const bouncedBody = JSON.stringify({
      event_type: "transfers#state-change",
      data: {
        resource: { id: Number(alipaySubmitted!.providerPayoutId), type: "transfer" },
        current_state: "bounced_back",
      },
    });
    const bouncedReq = new Request("https://app.example.com/api/webhooks/payouts/wise", {
      method: "POST",
      headers: {
        "x-delivery-id": "del-alipay-bounced",
        "x-signature-sha256": signWiseWebhook(bouncedBody),
      },
      body: bouncedBody,
    });
    const bouncedRes = await handleProviderWebhook(wiseWebhookDeps, {
      provider: "wise",
      request: bouncedReq,
      rawBody: bouncedBody,
      now: NOW,
    });
    expect(bouncedRes).toEqual({ status: "processed", payoutId: alipayPayout.id });
    expect(
      (await db.select().from(payouts).where(eq(payouts.id, alipayPayout.id)))[0]?.status,
    ).toBe("failed");
    expect((await payoutPreview(db)).ready.map((r) => r.partnerId)).toContain(
      alipayPartner.partnerId,
    );

    // 3. Remaining Wise email transfer synced via background sync -> paid & batch completed!
    const syncEmail = await syncSubmittedPayouts(
      { db, env: BASE_ENV, jobs, fetch: mockWiseFetch },
      { payoutId: emailPayout.id, now: NOW },
    );
    expect(syncEmail).toMatchObject({ checked: 1, paid: 1, failed: 0, errors: 0 });
    expect((await db.select().from(payouts).where(eq(payouts.id, emailPayout.id)))[0]?.status).toBe(
      "paid",
    );
    const [batchFinal] = await db
      .select()
      .from(payoutBatches)
      .where(eq(payoutBatches.id, batchId!));
    expect(batchFinal?.status).toBe("completed");
  });
});
