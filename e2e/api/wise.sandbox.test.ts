import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { WiseResolvedConfig } from "../../apps/app/src/server/payout-providers/providers/wise/config";
import type { ResolvedPayoutInstruction } from "../../apps/app/src/server/payout-providers/types";
import {
  createWisePayoutClient,
  WISE_PAY_BY_HAND,
} from "../../apps/app/src/server/payout-providers/providers/wise/client";

// Real Wise Sandbox V2 regression test (https://api.wise-sandbox.com).
// Verifies connection, profiles, balances, Quote -> Recipient -> Transfer for EUR IBAN,
// USD ACH, CNY Alipay (chinese_alipay), CNY China Bank (chinese_local_business), and Wise email,
// then reads each transfer back with client.syncPayout().
//
// It does not simulate a paid or bounced transfer: that needs a funded one, and Wise takes payment
// over the API only from businesses in some countries, which the sandbox account is not in. Wise
// suspends an unfunded transfer, so simulating it fails now and then. Those transitions are covered
// against a mock in apps/app/test/integration/payout-providers.test.ts.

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

describe("wise sandbox payouts", () => {
  let apiToken: string;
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
    const scaPrivateKeyPem = process.env.WISE_SANDBOX_SCA_PRIVATE_KEY?.trim() || null;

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
      // Not funded ("uncertain") is expected, see the top; the note must tell the owner what to do.
      expect(
        res.outcome === "submitted" || detail.includes(WISE_PAY_BY_HAND),
        `Unexpected outcome for ${res.payoutId}: ${res.outcome}, ${detail}`,
      ).toBe(true);
      console.info(`[wise-e2e]    ${res.payoutId} -> transfer #${transferId} (${res.outcome})`);
    }
  });
  it("reads every transfer back as submitted", async () => {
    console.info("[wise-e2e] 4. Reading transfers back with syncPayout()...");
    for (const { payoutId } of results) {
      const transferId = transferIdFor(payoutId);
      const synced = await client.syncPayout({
        payoutId,
        provider: "wise",
        providerPayoutId: transferId,
        providerBatchId: null,
        providerStatus: null,
      });
      expect(synced).toMatchObject({ status: "submitted", providerPayoutId: transferId });
      console.info(`[wise-e2e]    ${payoutId} -> synced submitted (${synced.providerStatus})`);
    }
  });
});
