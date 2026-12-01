import { describe, expect, it } from "vitest";
import {
  applicationSchema,
  aggregateReportSchema,
  canonicalRequest,
  hashEmailForMatch,
  oauthExchangeResponseSchema,
  partnerIndexEntrySchema,
  partnerSsoAssertionSchema,
  partnerSummaryResponseSchema,
  PATHS,
  pkceChallenge,
  PROTOCOL_VERSION,
  registerInstanceResponseSchema,
  type SignableRequest,
  signRequest,
  upsertProductSchema,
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

function acceptsSummaryMembershipOverride(value: Record<string, unknown>) {
  return partnerSummaryResponseSchema.safeParse({
    profileId: "pro_1",
    hasPayee: true,
    nextPayoutOn: null,
    memberships: [
      {
        partnerId: "prt_1",
        programId: "prg_1",
        programName: "Acme Pro",
        status: "approved",
        programOpen: true,
        referralUrl: null,
        shortUrl: null,
        promotionCode: null,
        balances: [],
        stats: { clicks30d: 0, customers30d: 0, clicksTotal: 0, customersTotal: 0 },
        nextPayout: [{ currency: "usd", payable: 100, minimum: 100, ready: true }],
        paidByMonth: [{ month: "2026-11", currency: "usd", amount: 100 }],
        ...value,
      },
    ],
  }).success;
}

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

describe("product schema and connection identity", () => {
  const product = {
    name: "P".repeat(80),
    websiteUrl: "https://saas.example.com",
    logoUrl: "https://saas.example.com/logo.png",
    about: "A".repeat(2000),
  };

  it("accepts the network product limits and requires HTTPS URLs", () => {
    expect(upsertProductSchema.parse(product)).toEqual(product);
    expect(upsertProductSchema.safeParse({ ...product, name: "P".repeat(81) }).success).toBe(false);
    expect(upsertProductSchema.safeParse({ ...product, about: "A".repeat(2001) }).success).toBe(
      false,
    );
    expect(
      upsertProductSchema.safeParse({ ...product, websiteUrl: "http://saas.example.com" }).success,
    ).toBe(false);
    expect(
      upsertProductSchema.safeParse({ ...product, logoUrl: "http://saas.example.com/logo.png" })
        .success,
    ).toBe(false);
    expect(
      upsertProductSchema.safeParse({
        ...product,
        logoUrl: `https://saas.example.com/${"a".repeat(2048)}`,
      }).success,
    ).toBe(false);
  });

  it("requires product identity and rejects the old company response", () => {
    const identity = {
      instanceId: "ins_1",
      companyId: "cmp_1",
      productId: "prd_1",
      productSlug: "acme",
      companyName: "Acme Company",
    };
    expect(registerInstanceResponseSchema.parse(identity)).toEqual(identity);
    expect(oauthExchangeResponseSchema.parse({ ...identity, matchKey: "m".repeat(48) })).toEqual({
      ...identity,
      matchKey: "m".repeat(48),
    });
    expect(
      registerInstanceResponseSchema.safeParse({
        ...identity,
        companyId: "cmp_1",
        companySlug: "acme",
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

  it("supports RESTful GET partner summary signing with empty body", async () => {
    const keys = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    const req: SignableRequest = {
      method: "GET",
      path: PATHS.instancePartnerSummary("pro_123"),
      timestamp: 1_800_000_000,
      idempotencyKey: "query_12345678",
      body: "",
    };
    const signature = await signRequest(keys.privateKey, req);
    await expect(
      verifyRequest({
        publicKey: keys.publicKey,
        request: req,
        signature,
        now: new Date(req.timestamp * 1000),
      }),
    ).resolves.toBe(true);
  });
});

describe("email match hashing, PKCE and strict partner schemas", () => {
  it("normalizes case and whitespace for HMAC email matching", async () => {
    const key = "k".repeat(48);
    const a = await hashEmailForMatch(key, " Alice@Example.COM ");
    const b = await hashEmailForMatch(key, "alice@example.com");
    const c = await hashEmailForMatch("m".repeat(48), "alice@example.com");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("computes standard S256 PKCE challenges", async () => {
    // RFC 7636 Appendix B test vector
    const challenge = await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
    expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("rejects plaintext email in partner index entries and accepts summary responses", async () => {
    const validHash = await hashEmailForMatch("k".repeat(48), "alice@example.com");
    expect(
      partnerIndexEntrySchema.safeParse({
        partnerId: "prt_1",
        programId: "prg_1",
        emailHash: validHash,
        status: "approved",
        linkedProfileId: null,
      }).success,
    ).toBe(true);
    expect(
      partnerIndexEntrySchema.safeParse({
        partnerId: "prt_1",
        programId: "prg_1",
        emailHash: validHash,
        email: "alice@example.com",
        status: "approved",
        linkedProfileId: null,
      }).success,
    ).toBe(false);
    expect(
      partnerSummaryResponseSchema.safeParse({
        profileId: "pro_1",
        hasPayee: true,
        nextPayoutOn: "2026-12-01",
        memberships: [
          {
            partnerId: "prt_1",
            programId: "prg_1",
            programName: "Acme Pro",
            status: "approved",
            programOpen: true,
            referralUrl: "https://acme.example.com/?via=alice",
            shortUrl: null,
            promotionCode: "ALICE10",
            balances: [{ currency: "usd", pending: 1000, approved: 5000, paid: 2000 }],
            stats: { clicks30d: 12, customers30d: 3, clicksTotal: 80, customersTotal: 9 },
            nextPayout: [{ currency: "usd", payable: 5000, minimum: 5000, ready: true }],
            paidByMonth: [{ month: "2026-11", currency: "usd", amount: 2000 }],
          },
        ],
      }).success,
    ).toBe(true);
  });

  it("validates real-time summary amounts, month keys and payout readiness", () => {
    expect(acceptsSummaryMembershipOverride({})).toBe(true);
    expect(
      acceptsSummaryMembershipOverride({
        stats: { clicks30d: -1, customers30d: 0, clicksTotal: 0, customersTotal: 0 },
      }),
    ).toBe(false);
    expect(
      acceptsSummaryMembershipOverride({
        nextPayout: [{ currency: "usd", payable: 0, minimum: 0, ready: true }],
      }),
    ).toBe(false);
    expect(
      acceptsSummaryMembershipOverride({
        nextPayout: [{ currency: "usd", payable: 99, minimum: 100, ready: true }],
      }),
    ).toBe(false);
    expect(
      acceptsSummaryMembershipOverride({
        paidByMonth: [{ month: "2026-13", currency: "usd", amount: 100 }],
      }),
    ).toBe(false);
    expect(
      acceptsSummaryMembershipOverride({
        paidByMonth: [{ month: "2026-11", currency: "usd", amount: -1 }],
      }),
    ).toBe(false);
    const payout = { currency: "usd", payable: 0, minimum: 0, ready: false };
    expect(
      acceptsSummaryMembershipOverride({
        nextPayout: Array.from({ length: 20 }, () => ({ ...payout })),
      }),
    ).toBe(true);
    expect(
      acceptsSummaryMembershipOverride({
        nextPayout: Array.from({ length: 21 }, () => ({ ...payout })),
      }),
    ).toBe(false);
    const month = { month: "2026-11", currency: "usd", amount: 0 };
    expect(
      acceptsSummaryMembershipOverride({
        paidByMonth: Array.from({ length: 240 }, () => ({ ...month })),
      }),
    ).toBe(true);
    expect(
      acceptsSummaryMembershipOverride({
        paidByMonth: Array.from({ length: 241 }, () => ({ ...month })),
      }),
    ).toBe(false);
  });

  it("accepts every SSO destination and rejects an unrecognised assertion target", () => {
    const assertion = {
      v: 1,
      instanceId: "ins_1",
      profileId: "pro_1",
      email: "pat@example.com",
      jti: "sso_nonce_123456",
      exp: 1_800_000_000,
    };
    for (const target of [
      "home",
      "payout-method",
      "links",
      "earnings",
      "commissions",
      "programs",
    ]) {
      expect(partnerSsoAssertionSchema.safeParse({ ...assertion, target }).success).toBe(true);
    }
    expect(partnerSsoAssertionSchema.safeParse({ ...assertion, target: "admin" }).success).toBe(
      false,
    );
  });
});
