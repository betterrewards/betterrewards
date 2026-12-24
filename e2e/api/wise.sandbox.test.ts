import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import type { WiseResolvedConfig } from "../../apps/app/src/server/payout-providers/providers/wise/config";
import type { ResolvedPayoutInstruction } from "../../apps/app/src/server/payout-providers/types";
import { createWisePayoutClient } from "../../apps/app/src/server/payout-providers/providers/wise/client";

// Real Wise Sandbox V2 regression test (https://api.wise-sandbox.com).
// Verifies connection, profiles, balances, Quote -> Recipient -> Transfer for EUR IBAN,
// USD ACH, CNY Alipay (chinese_alipay), CNY China Bank (chinese_local_business), and Wise email,
// plus Sandbox Simulation transitions -> client.syncPayout().

const BASE = "https://api.wise-sandbox.com";

// Wise processes a transfer in the background and asks for at least 5 seconds between funding and
// each simulated step. Going faster fails now and then with "Transfer processing is suspended".
// https://docs.wise.com/guides/product/send-money/tracking/transfer-statuses
const SIMULATION_GAP_MS = 6_000;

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

async function simulateSteps(
  apiToken: string,
  payoutId: string,
  transferId: string,
  steps: readonly string[],
) {
  for (const step of steps) {
    await sleep(SIMULATION_GAP_MS);
    const sim = await rawWise(apiToken, `/v1/simulation/transfers/${transferId}/${step}`);
    expect(
      sim.status,
      `Simulation ${step} failed for ${payoutId}: ${JSON.stringify(sim.json)}`,
    ).toBe(200);
  }
  await sleep(SIMULATION_GAP_MS);
}

describe("wise sandbox payouts", () => {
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
    if (!tid) throw new Error(`Expected Wise transferId for ${payoutId}`);
    return tid;
  };
  beforeAll(async () => {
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
  it("checks profiles via testConnection()", async () => {
    console.info("[wise-e2e] 1. Checking profiles via testConnection()...");
    const initClient = createWisePayoutClient(probeConfig);
    const conn1 = await initClient.testConnection();
    expect(conn1.ok, `Wise testConnection failed: ${conn1.message}`).toBe(true);
    const profiles = conn1.profiles ?? [];
    const business =
      profiles.find((p) => p.id === probeConfig.profileId) ??
      profiles.find((p) => p.type.toUpperCase() === "BUSINESS") ??
      profiles[0];
    if (!business) throw new Error("Expected at least one Wise profile");
    profileId = business.id;
    console.info(`[wise-e2e]    Using profile ${profileId} (${business.type}: ${business.name})`);

    const config: WiseResolvedConfig = { ...probeConfig, profileId };
    client = createWisePayoutClient(config);
  });
  it("checks balances and tops up sandbox funds", async () => {
    console.info("[wise-e2e] 2. Checking balances...");
    const conn2 = await client.testConnection();
    expect(conn2.ok, `Wise balance check failed: ${conn2.message}`).toBe(true);
    expect(
      conn2.balances && conn2.balances.length > 0,
      "Expected Wise sandbox balances",
    ).toBeTruthy();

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
  it("submits five payout types", async () => {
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
    expect(results.length).toBe(cases.length);

    for (const res of results) {
      expect(
        res.outcome,
        `Unexpected rejection for ${res.payoutId}: ${"error" in res ? res.error : ""}`,
      ).not.toBe("rejected");
      const transferId = "providerPayoutId" in res ? res.providerPayoutId : null;
      const detail = "error" in res ? res.error : "";
      expect(
        transferId,
        `Expected Wise transferId for ${res.payoutId} (outcome=${res.outcome}, error=${detail})`,
      ).toBeTruthy();
      // With an SCA key every transfer is funded. Without one a transfer may stay unfunded
      // ("uncertain"), and then its error must tell the owner to add the key.
      expect(
        scaPrivateKeyPem ? ["submitted"] : ["submitted", "uncertain"],
        `Unexpected outcome for ${res.payoutId}: ${detail}`,
      ).toContain(res.outcome);
      expect(
        res.outcome === "uncertain" && !/SCA \(2FA\)/i.test(detail),
        `Expected clear SCA guidance when no SCA key is configured, got: ${detail}`,
      ).toBe(false);
      console.info(`[wise-e2e]    ${res.payoutId} -> transfer #${transferId} (${res.outcome})`);
    }
  });
  it("simulates lifecycle and syncs paid payouts", async () => {
    console.info("[wise-e2e] 4. Simulating transfer lifecycle and verifying syncPayout()...");
    for (const id of [`pay_eur_${runId}`, `pay_usd_${runId}`, `pay_alipay_${runId}`]) {
      const transferId = transferIdFor(id);
      await simulateSteps(apiToken, id, transferId, [
        "processing",
        "funds_converted",
        "outgoing_payment_sent",
      ]);
      const synced = await client.syncPayout({
        payoutId: id,
        provider: "wise",
        providerPayoutId: transferId,
        providerBatchId: null,
        providerStatus: null,
      });
      if (synced.status !== "paid") {
        throw new Error(`Expected ${id} to sync as paid, got ${JSON.stringify(synced)}`);
      }
      expect(synced.reference).toBe(`wise:${transferId}`);
      console.info(`[wise-e2e]    ${id} -> synced paid (${synced.reference})`);
    }
  });
  it("simulates a bounced CNY bank payout as failed", async () => {
    // Simulate CNY bank -> bounced_back -> failed
    const cnyTid = transferIdFor(`pay_cnybank_${runId}`);
    await simulateSteps(apiToken, `pay_cnybank_${runId}`, cnyTid, [
      "processing",
      "funds_converted",
      "outgoing_payment_sent",
      "bounced_back",
    ]);
    const cnySynced = await client.syncPayout({
      payoutId: `pay_cnybank_${runId}`,
      provider: "wise",
      providerPayoutId: cnyTid,
      providerBatchId: null,
      providerStatus: null,
    });
    expect(
      cnySynced.status,
      `Expected bounced_back to sync as failed: ${JSON.stringify(cnySynced)}`,
    ).toBe("failed");
    console.info(
      `[wise-e2e]    pay_cnybank_${runId} -> synced failed (${cnySynced.providerStatus})`,
    );
  });
  it("keeps the Wise email payout submitted", async () => {
    // Wise email recipient waits for recipient input -> stays submitted
    const emailTid = transferIdFor(`pay_email_${runId}`);
    const emailSynced = await client.syncPayout({
      payoutId: `pay_email_${runId}`,
      provider: "wise",
      providerPayoutId: emailTid,
      providerBatchId: null,
      providerStatus: null,
    });
    expect(emailSynced.status).toBe("submitted");
    console.info(
      `[wise-e2e]    pay_email_${runId} -> synced submitted (${emailSynced.providerStatus})`,
    );
  });
});
