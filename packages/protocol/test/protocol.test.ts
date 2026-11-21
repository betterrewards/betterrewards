import { describe, expect, it } from "vitest";
import {
  applicationSchema,
  aggregateReportSchema,
  canonicalRequest,
  PROTOCOL_VERSION,
  type SignableRequest,
  signRequest,
  verifyRequest,
} from "../src/index";

const report = {
  instanceId: "ins_1",
  periodStart: "2026-11-01T00:00:00Z",
  periodEnd: "2026-12-01T00:00:00Z",
  clicks: 120,
  referrals: 7,
  activePartners: 3,
  commissions: [{ currency: "usd", earned: 12_000, paid: 8_000 }],
};

describe("aggregate report schema", () => {
  it("accepts aggregates", () => {
    expect(aggregateReportSchema.parse(report)).toEqual({ ...report, partners: [] });
  });

  it("rejects any extra field, so PII cannot be smuggled in", () => {
    expect(aggregateReportSchema.safeParse({ ...report, customerEmails: ["a@b.c"] }).success).toBe(
      false,
    );
    expect(
      aggregateReportSchema.safeParse({
        ...report,
        commissions: [{ currency: "usd", earned: 1, paid: 0, partnerIban: "DE00" }],
      }).success,
    ).toBe(false);
  });
});

describe("application schema", () => {
  const base = {
    applicationId: "apl_1",
    programId: "prg_1",
    profileId: "pro_1",
    displayName: "Pat",
    verified: false,
    channels: [{ url: "https://www.youtube.com/@pat", type: "YouTube" }],
    note: null,
    createdAt: "2026-11-22T00:00:00.000Z",
  };

  it("accepts applications with or without a reputation snapshot", () => {
    expect(applicationSchema.safeParse(base).success).toBe(true);
    const reputation = {
      level: "trusted",
      companies: 3,
      referrals: 40,
      activeCustomers: 30,
      voidRate: 0.05,
    };
    expect(applicationSchema.safeParse({ ...base, reputation }).success).toBe(true);
  });

  it("rejects an email or unknown reputation fields", () => {
    expect(applicationSchema.safeParse({ ...base, email: "pat@example.com" }).success).toBe(false);
    const reputation = {
      level: "new",
      companies: 0,
      referrals: 0,
      activeCustomers: 0,
      voidRate: 0,
      email: "x",
    };
    expect(applicationSchema.safeParse({ ...base, reputation }).success).toBe(false);
  });
});

describe("request signing", () => {
  const request: SignableRequest = {
    method: "post",
    path: `/${PROTOCOL_VERSION}/reports`,
    timestamp: 1_800_000_000,
    idempotencyKey: "idem_1",
    body: JSON.stringify(report),
  };

  it("builds a canonical string over method, path, time, idempotency key and body hash", async () => {
    const canonical = await canonicalRequest(request);
    const lines = canonical.split("\n");
    expect(lines.slice(0, 4)).toEqual(["POST", "/v1/reports", "1800000000", "idem_1"]);
    expect(lines[4]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("signs with Ed25519 and verifies, rejecting tampering and stale timestamps", async () => {
    const keys = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    const signature = await signRequest(keys.privateKey, request);
    const now = new Date(request.timestamp * 1000);

    await expect(
      verifyRequest({ publicKey: keys.publicKey, request, signature, now }),
    ).resolves.toBe(true);
    await expect(
      verifyRequest({
        publicKey: keys.publicKey,
        request: { ...request, body: `${request.body} ` },
        signature,
        now,
      }),
    ).resolves.toBe(false);
    await expect(
      verifyRequest({
        publicKey: keys.publicKey,
        request: { ...request, idempotencyKey: "idem_2" },
        signature,
        now,
      }),
    ).resolves.toBe(false);
    await expect(
      verifyRequest({
        publicKey: keys.publicKey,
        request,
        signature,
        now: new Date(now.getTime() + 301_000),
      }),
    ).resolves.toBe(false);
  });
});
