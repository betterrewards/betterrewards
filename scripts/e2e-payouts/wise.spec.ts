import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type {
  ResolvedPayoutInstruction,
  WiseResolvedConfig,
} from "../../apps/app/src/server/payout-providers/types";
import { createWisePayoutClient } from "../../apps/app/src/server/payout-providers/providers/wise/client";

// Real Wise Sandbox V2 regression test (https://api.wise-sandbox.com).
// Verifies connection, profiles, balances, Quote -> Recipient -> Transfer for EUR IBAN,
// USD ACH, CNY Alipay (chinese_alipay), CNY China Bank (chinese_local_business), and Wise email,
// plus Sandbox Simulation transitions -> client.syncPayout().

const BASE = "https://api.wise-sandbox.com";

function readToken(): string {
  if (process.env.WISE_SANDBOX_API_TOKEN?.trim()) {
    return process.env.WISE_SANDBOX_API_TOKEN.trim();
  }
  if (process.env.WISE_TOKEN_FILE) {
    return readFileSync(process.env.WISE_TOKEN_FILE, "utf8").trim();
  }
  throw new Error("Set WISE_SANDBOX_API_TOKEN (or WISE_TOKEN_FILE)");
}

async function rawWise(
  apiToken: string,
  path: string,
  init: { method: string; body?: unknown } = { method: "GET" },
) {
  const res = await fetch(`${BASE}${path}`, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let json: unknown = text;
  try {
    json = JSON.parse(text);
  } catch {
    // keep raw text
  }
  return { status: res.status, json };
}

import { test } from "@playwright/test";

test.describe.serial("wise sandbox payouts", () => {
  let apiToken: string;
  let scaPrivateKeyPem: string | null;
  let profileId: string;
  let probeConfig: WiseResolvedConfig;
  let client: ReturnType<typeof createWisePayoutClient>;
  let results: Awaited<ReturnType<typeof client.submitPayouts>>;
  let runId: string;
  const transferIdFor = (payoutId: string): string => {
    const res = new Map(results.map((r) => [r.payoutId, r])).get(payoutId);
    const tid = res && "providerPayoutId" in res ? res.providerPayoutId : null;
    assert.ok(tid, `Expected Wise transferId for ${payoutId}`);
    return tid;
  };
  test.beforeAll(async () => {
    apiToken = readToken();
    scaPrivateKeyPem = process.env.WISE_SANDBOX_SCA_PRIVATE_KEY?.trim() || null;

    probeConfig = {
      provider: "wise",
      enabled: true,
      mode: "sandbox",
      source: "environment",
      apiToken,
      profileId: process.env.WISE_SANDBOX_PROFILE_ID?.trim() || null,
      sourceCurrency: null,
      scaPrivateKeyPem,
      scaPublicKeyPem: null,
    };
  });
  test("checks profiles via testConnection()", async () => {
    console.info("[wise-e2e] 1. Checking profiles via testConnection()...");
    const initClient = createWisePayoutClient(probeConfig);
    const conn1 = await initClient.testConnection();
    assert.equal(conn1.ok, true, `Wise testConnection failed: ${conn1.message}`);
    assert.ok(conn1.profiles && conn1.profiles.length > 0, "Expected at least one Wise profile");

    const business =
      conn1.profiles.find((p) => p.id === probeConfig.profileId) ??
      conn1.profiles.find((p) => p.type.toUpperCase() === "BUSINESS") ??
      conn1.profiles[0];
    assert.ok(business, "Expected at least one Wise profile");
    profileId = business.id;
    console.info(`[wise-e2e]    Using profile ${profileId} (${business.type}: ${business.name})`);

    const config: WiseResolvedConfig = { ...probeConfig, profileId };
    client = createWisePayoutClient(config);
  });
  test("checks balances and tops up sandbox funds", async () => {
    console.info("[wise-e2e] 2. Checking balances...");
    const conn2 = await client.testConnection();
    assert.equal(conn2.ok, true, `Wise balance check failed: ${conn2.message}`);
    assert.ok(conn2.balances && conn2.balances.length > 0, "Expected Wise sandbox balances");

    // Top up USD / EUR sandbox balances if low
    const balRaw = await rawWise(apiToken, `/v4/profiles/${profileId}/balances?types=STANDARD`);
    if (Array.isArray(balRaw.json)) {
      for (const item of balRaw.json) {
        if (typeof item !== "object" || item === null) continue;
        const row = Object.fromEntries(Object.entries(item));
        const currency = typeof row.currency === "string" ? row.currency : "";
        const balanceId = typeof row.id === "number" ? row.id : null;
        const amountObj =
          typeof row.amount === "object" && row.amount !== null
            ? Object.fromEntries(Object.entries(row.amount))
            : {};
        const value = typeof amountObj.value === "number" ? amountObj.value : 0;
        if (balanceId !== null && (currency === "USD" || currency === "EUR") && value < 500) {
          await rawWise(apiToken, "/v1/simulation/balance/topup", {
            method: "POST",
            body: { profileId: Number(profileId), balanceId, currency, amount: 5000 },
          });
        }
      }
    }
  });
  test("submits five payout types", async () => {
    runId = Date.now().toString(36);
    const cases: ResolvedPayoutInstruction[] = [
      {
        payoutId: `pay_eur_${runId}`,
        batchId: `pob_${runId}`,
        idempotencyKey: `wise:pay_eur_${runId}`,
        partnerId: "ptr_eur",
        partnerName: "Marie Curie",
        partnerEmail: "marie@example.com",
        programName: "Pro",
        businessName: "BetterRewards",
        currency: "eur",
        amount: 1500,
        payeeMethod: "bank_transfer",
        payeeDetails: "EUR IBAN",
        structured: {
          kind: "bank_transfer",
          currency: "EUR",
          accountHolderName: "Marie Curie",
          iban: "DE89370400440532013000",
        },
        legalName: "Marie Curie",
      },
      {
        payoutId: `pay_usd_${runId}`,
        batchId: `pob_${runId}`,
        idempotencyKey: `wise:pay_usd_${runId}`,
        partnerId: "ptr_usd",
        partnerName: "John Smith",
        partnerEmail: "john@example.com",
        programName: "Pro",
        businessName: "BetterRewards",
        currency: "usd",
        amount: 2000,
        payeeMethod: "bank_transfer",
        payeeDetails: "USD ACH",
        structured: {
          kind: "bank_transfer",
          currency: "USD",
          accountHolderName: "John Smith",
          routingNumber: "026073150",
          accountNumber: "1234567890",
          accountType: "CHECKING",
          country: "US",
          state: "NY",
          city: "New York",
          firstLine: "123 Main St",
          postCode: "10001",
        },
        legalName: "John Smith",
      },
      {
        payoutId: `pay_alipay_${runId}`,
        batchId: `pob_${runId}`,
        idempotencyKey: `wise:pay_alipay_${runId}`,
        partnerId: "ptr_ali",
        partnerName: "San Zhang",
        partnerEmail: "san@example.com",
        programName: "Pro",
        businessName: "BetterRewards",
        currency: "usd",
        amount: 2500,
        payeeMethod: "alipay",
        payeeDetails: "Alipay",
        structured: {
          kind: "alipay",
          legalNamePinyin: "San Zhang",
          alipayId: "13800138000",
          city: "Shanghai",
          firstLine: "100 Nanjing Road",
          postCode: "200001",
        },
        legalName: "San Zhang",
      },
      {
        payoutId: `pay_cnybank_${runId}`,
        batchId: `pob_${runId}`,
        idempotencyKey: `wise:pay_cnybank_${runId}`,
        partnerId: "ptr_cny",
        partnerName: "Acme Tech Co Ltd",
        partnerEmail: "cny@example.com",
        programName: "Pro",
        businessName: "BetterRewards",
        currency: "usd",
        amount: 2500,
        payeeMethod: "bank_transfer",
        payeeDetails: "CNY Bank",
        structured: {
          kind: "bank_transfer",
          currency: "CNY",
          accountHolderName: "Acme Tech Co Ltd",
          bic: "ICBKCNBJ",
          accountNumber: "6222020200012345678",
          city: "Shanghai",
          firstLine: "100 Nanjing Road",
          postCode: "200001",
        },
        legalName: "Acme Tech Co Ltd",
      },
      {
        payoutId: `pay_email_${runId}`,
        batchId: `pob_${runId}`,
        idempotencyKey: `wise:pay_email_${runId}`,
        partnerId: "ptr_email",
        partnerName: "Wise Partner",
        partnerEmail: "wise-partner@example.com",
        programName: "Pro",
        businessName: "BetterRewards",
        currency: "eur",
        amount: 1000,
        payeeMethod: "wise",
        payeeDetails: "wise-partner@example.com",
        structured: null,
        legalName: "Wise Partner",
      },
    ];

    console.info("[wise-e2e] 3. Submitting 5 payout types against real Wise Sandbox V2...");
    results = await client.submitPayouts(cases);
    assert.equal(results.length, cases.length);

    for (const res of results) {
      assert.notEqual(
        res.outcome,
        "rejected",
        `Unexpected rejection for ${res.payoutId}: ${"error" in res ? res.error : ""}`,
      );
      const transferId = "providerPayoutId" in res ? res.providerPayoutId : null;
      assert.ok(transferId, `Expected Wise transferId for ${res.payoutId}`);
      if (scaPrivateKeyPem) {
        assert.equal(
          res.outcome,
          "submitted",
          `Expected funded transfer when SCA key is set for ${res.payoutId}: ${"error" in res ? res.error : ""}`,
        );
      } else if (res.outcome === "uncertain") {
        assert.match(
          res.error,
          /SCA \(2FA\)/i,
          `Expected clear SCA guidance when no SCA key is configured, got: ${res.error}`,
        );
      }
      console.info(`[wise-e2e]    ${res.payoutId} -> transfer #${transferId} (${res.outcome})`);
    }
  });
  test("simulates lifecycle and syncs paid payouts", async () => {
    console.info("[wise-e2e] 4. Simulating transfer lifecycle and verifying syncPayout()...");
    for (const id of [`pay_eur_${runId}`, `pay_usd_${runId}`, `pay_alipay_${runId}`]) {
      const transferId = transferIdFor(id);
      for (const step of ["processing", "funds_converted", "outgoing_payment_sent"]) {
        const sim = await rawWise(apiToken, `/v1/simulation/transfers/${transferId}/${step}`);
        assert.equal(
          sim.status,
          200,
          `Simulation ${step} failed for ${id}: ${JSON.stringify(sim.json)}`,
        );
      }
      const synced = await client.syncPayout({
        payoutId: id,
        provider: "wise",
        providerPayoutId: transferId,
        providerBatchId: null,
        providerStatus: null,
      });
      assert.equal(
        synced.status,
        "paid",
        `Expected ${id} to sync as paid, got ${JSON.stringify(synced)}`,
      );
      assert.equal(synced.reference, `wise:${transferId}`);
      console.info(`[wise-e2e]    ${id} -> synced paid (${synced.reference})`);
    }
  });
  test("simulates a bounced CNY bank payout as failed", async () => {
    // Simulate CNY bank -> bounced_back -> failed
    const cnyTid = transferIdFor(`pay_cnybank_${runId}`);
    for (const step of ["processing", "funds_converted", "outgoing_payment_sent", "bounced_back"]) {
      const sim = await rawWise(apiToken, `/v1/simulation/transfers/${cnyTid}/${step}`);
      assert.equal(
        sim.status,
        200,
        `Simulation ${step} failed for CNY bank: ${JSON.stringify(sim.json)}`,
      );
    }
    const cnySynced = await client.syncPayout({
      payoutId: `pay_cnybank_${runId}`,
      provider: "wise",
      providerPayoutId: cnyTid,
      providerBatchId: null,
      providerStatus: null,
    });
    assert.equal(
      cnySynced.status,
      "failed",
      `Expected bounced_back to sync as failed: ${JSON.stringify(cnySynced)}`,
    );
    console.info(
      `[wise-e2e]    pay_cnybank_${runId} -> synced failed (${cnySynced.providerStatus})`,
    );
  });
  test("keeps the Wise email payout submitted", async () => {
    // Wise email recipient waits for recipient input -> stays submitted
    const emailTid = transferIdFor(`pay_email_${runId}`);
    const emailSynced = await client.syncPayout({
      payoutId: `pay_email_${runId}`,
      provider: "wise",
      providerPayoutId: emailTid,
      providerBatchId: null,
      providerStatus: null,
    });
    assert.equal(emailSynced.status, "submitted");
    console.info(
      `[wise-e2e]    pay_email_${runId} -> synced submitted (${emailSynced.providerStatus})`,
    );
  });
});
