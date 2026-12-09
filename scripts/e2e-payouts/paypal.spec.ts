import assert from "node:assert/strict";
import { createPayPalPayoutClient } from "../../apps/app/src/server/payout-providers/providers/paypal/client";
import type {
  PayPalResolvedConfig,
  ResolvedPayoutInstruction,
} from "../../apps/app/src/server/payout-providers/types";

// Real PayPal Payouts Sandbox regression test (https://api-m.sandbox.paypal.com).
// Verifies OAuth2 client_credentials, POST /v1/payments/payouts, and GET batch/item sync.

import { test } from "@playwright/test";

test.describe.serial("paypal sandbox payouts", () => {
  let client: ReturnType<typeof createPayPalPayoutClient>;
  let item: ResolvedPayoutInstruction;
  let receiverEmail: string;
  let res: Awaited<ReturnType<typeof client.submitPayouts>>[number];
  let synced: Awaited<ReturnType<typeof client.syncPayout>>;
  test.beforeAll(async () => {
    const clientId = process.env.PAYPAL_SANDBOX_CLIENT_ID?.trim();
    const clientSecret = process.env.PAYPAL_SANDBOX_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      throw new Error("Set PAYPAL_SANDBOX_CLIENT_ID and PAYPAL_SANDBOX_CLIENT_SECRET");
    }
    receiverEmail =
      process.env.PAYPAL_SANDBOX_RECEIVER_EMAIL?.trim() || "sb-partner@personal.example.com";

    const config: PayPalResolvedConfig = {
      provider: "paypal",
      enabled: true,
      mode: "sandbox",
      source: "environment",
      clientId,
      clientSecret,
      webhookId: process.env.PAYPAL_SANDBOX_WEBHOOK_ID?.trim() || null,
    };

    client = createPayPalPayoutClient(config);
  });
  test("checks OAuth2 credentials", async () => {
    console.info("[paypal-e2e] 1. Checking OAuth2 credentials via testConnection()...");
    const conn = await client.testConnection();
    assert.equal(conn.ok, true, `PayPal testConnection failed: ${conn.message}`);
  });
  test("submits a $1.00 test payout", async () => {
    const runId = Date.now().toString(36);
    item = {
      payoutId: `pay_pp_${runId}`,
      batchId: `pob_${runId}`,
      idempotencyKey: `paypal:pay_pp_${runId}`,
      partnerId: "ptr_pp",
      partnerName: "Sandbox Partner",
      partnerEmail: receiverEmail,
      programName: "Pro",
      businessName: "BetterRewards",
      currency: "usd",
      amount: 100, // $1.00 USD
      payeeMethod: "paypal",
      payeeDetails: receiverEmail,
      structured: null,
      legalName: "Sandbox Partner",
    };

    console.info("[paypal-e2e] 2. Submitting $1.00 USD test payout to PayPal Sandbox...");
    [res] = await client.submitPayouts([item]);
    assert.ok(res, "Expected one submit result");
    assert.equal(
      res.outcome,
      "submitted",
      `Expected PayPal submit to succeed, got ${JSON.stringify(res)}`,
    );
    assert.ok(res.providerBatchId, "Expected PayPal payout_batch_id");
    console.info(`[paypal-e2e]    Submitted batch ${res.providerBatchId} (${res.providerStatus})`);
  });
  test("syncs batch status", async () => {
    console.info("[paypal-e2e] 3. Querying batch/item status via syncPayout()...");
    synced = await client.syncPayout({
      payoutId: item.payoutId,
      provider: "paypal",
      providerPayoutId: res.providerPayoutId,
      providerBatchId: res.providerBatchId,
      providerStatus: res.providerStatus,
    });
    assert.ok(
      synced.status === "paid" || synced.status === "submitted" || synced.status === "failed",
      `Unexpected sync status: ${JSON.stringify(synced)}`,
    );
    console.info(
      `[paypal-e2e]    Batch sync -> status=${synced.status} providerStatus=${synced.providerStatus} itemId=${synced.providerPayoutId}`,
    );
  });
  test("syncs the single payout item", async () => {
    if (synced.providerPayoutId) {
      console.info("[paypal-e2e] 4. Querying single payout item directly via syncPayout()...");
      const byItem = await client.syncPayout({
        payoutId: item.payoutId,
        provider: "paypal",
        providerPayoutId: synced.providerPayoutId,
        providerBatchId: res.providerBatchId,
        providerStatus: synced.providerStatus,
      });
      assert.equal(byItem.providerPayoutId, synced.providerPayoutId);
      console.info(
        `[paypal-e2e]    Item sync  -> status=${byItem.status} providerStatus=${byItem.providerStatus}`,
      );
    }
  });
});
