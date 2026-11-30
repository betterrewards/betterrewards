import { describe, expect, it } from "vitest";
import {
  applicationSchema,
  aggregateReportSchema,
  canonicalRequest,
  hashEmailForMatch,
  oauthExchangeResponseSchema,
  partnerIndexEntrySchema,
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
          },
        ],
      }).success,
    ).toBe(true);
  });
});
