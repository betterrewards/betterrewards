import { describe, expect, it } from "vitest";
import {
  applicationSchema,
  consentAssertionSchema,
  createProtocolClient,
  generateKeyPairStrings,
  HEADERS,
  importPrivateKey,
  importPublicKey,
  instanceCapabilitiesSchema,
  listingSchema,
  oauthExchangeResponseSchema,
  PATHS,
  ProtocolError,
  publicKeyFromPrivateKey,
  signToken,
  verifyRequest,
  verifyToken,
} from "../src/index";

describe("keys", () => {
  it("round-trips key strings and derives the public key from the private key", async () => {
    const pair = await generateKeyPairStrings();
    expect(pair.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await publicKeyFromPrivateKey(pair.privateKey)).toBe(pair.publicKey);
    await expect(importPublicKey("AAAA")).rejects.toThrow(/32 bytes/);
  });

  it("signs tokens that only verify unmodified, with the right key", async () => {
    const network = await generateKeyPairStrings();
    const other = await generateKeyPairStrings();
    const token = await signToken(await importPrivateKey(network.privateKey), { hello: "world" });
    const publicKey = await importPublicKey(network.publicKey);
    await expect(verifyToken(publicKey, token)).resolves.toEqual({ hello: "world" });
    await expect(verifyToken(await importPublicKey(other.publicKey), token)).resolves.toBeNull();
    const [body, signature] = token.split(".");
    await expect(verifyToken(publicKey, `${body}x.${signature}`)).resolves.toBeNull();
    await expect(verifyToken(publicKey, "garbage")).resolves.toBeNull();
  });
});

describe("message schemas", () => {
  it("rejects personal data an application or listing must not carry", () => {
    const application = {
      applicationId: "app_1",
      programId: "prg_1",
      profileId: "pro_1",
      displayName: "Ada",
      verified: true,
      channels: [{ url: "https://video.example.org/@ada", type: "video" }],
      note: null,
      createdAt: "2026-11-22T00:00:00.000Z",
    };
    expect(applicationSchema.parse(application)).toEqual(application);
    expect(applicationSchema.safeParse({ ...application, email: "ada@example.com" }).success).toBe(
      false,
    );
    const listing = {
      programId: "prg_1",
      name: "Creators",
      description: null,
      rate: { type: "percent", bps: 3000 },
      duration: { kind: "lifetime" },
      holdDays: 30,
      attributionWindowDays: 90,
      discountBps: null,
      appStoreOffer: false,
      googlePlayOffer: true,
      landingUrl: "https://saas.example.com/",
    };
    expect(listingSchema.parse(listing)).toEqual(listing);
    expect(listingSchema.safeParse({ ...listing, stripeApiKey: "rk_" }).success).toBe(false);

    const capabilities = {
      billing: [
        {
          provider: "stripe",
          mode: "live",
          verified: true,
          platforms: ["web"],
        },
        {
          provider: "app_store",
          mode: "live",
          verified: true,
          platforms: ["ios"],
        },
        {
          provider: "google_play",
          mode: "sandbox",
          verified: true,
          platforms: ["android"],
        },
        {
          provider: "revenuecat",
          mode: "live",
          verified: true,
          platforms: ["ios", "android"],
        },
      ],
      tracking: { webSnippetVerified: true, webAttributionVerified: true },
      payouts: {
        methods: ["paypal", "wise", "bank_transfer", "alipay"],
        automatedProviders: ["paypal", "wise"],
        payoutDay: 1,
      },
      autoApprovePartners: false,
    };
    expect(instanceCapabilitiesSchema.parse(capabilities)).toEqual(capabilities);
    expect(
      instanceCapabilitiesSchema.safeParse({ ...capabilities, secretKey: "bad" }).success,
    ).toBe(false);
    expect(
      instanceCapabilitiesSchema.safeParse({
        ...capabilities,
        billing: [{ provider: "stripe", mode: "live", verified: true, platforms: ["desktop"] }],
      }).success,
    ).toBe(false);
    // Protocol v1 compatibility: instances that predate platform reporting still parse.
    expect(
      instanceCapabilitiesSchema.safeParse({
        ...capabilities,
        billing: [{ provider: "stripe", mode: "live", verified: true }],
      }).success,
    ).toBe(true);
  });

  it("requires the consent assertion to name the instance, state and expiry", () => {
    expect(
      consentAssertionSchema.safeParse({
        v: 1,
        instanceId: "ins_1",
        profileId: "pro_1",
        consentId: "con_1",
        email: "ada@example.com",
        displayName: "Ada",
        state: "s".repeat(16),
        exp: 1_800_000_000,
      }).success,
    ).toBe(true);
  });
});

describe("createProtocolClient", () => {
  it("signs every request so the network can verify it, and remembers the instance id", async () => {
    const instance = await generateKeyPairStrings();
    const publicKey = await importPublicKey(instance.publicKey);
    const seen: { path: string; headers: Headers; body: string }[] = [];
    const fakeFetch = (async (url: URL, init: RequestInit) => {
      const headers = new Headers(init.headers);
      const body = typeof init.body === "string" ? init.body : "";
      const path = `${url.pathname}${url.search}`;
      seen.push({ path, headers, body });
      const ok = await verifyRequest({
        publicKey,
        request: {
          method: init.method ?? "GET",
          path,
          timestamp: Number(headers.get(HEADERS.timestamp)),
          idempotencyKey: headers.get(HEADERS.idempotencyKey) ?? "",
          body,
        },
        signature: headers.get(HEADERS.signature) ?? "",
        now: new Date(),
      });
      if (!ok)
        return Response.json({ error: { code: "bad_signature", message: "no" } }, { status: 401 });
      if (path === PATHS.register) {
        return Response.json({
          instanceId: "ins_42",
          companyId: "cmp_42",
          productId: "prd_42",
          productSlug: "example-saas",
          companyName: "Example Company",
        });
      }
      if (path.startsWith(PATHS.applications))
        return Response.json({ applications: [], cursor: "7" });
      return new Response(null, { status: 204 });
    }) as typeof fetch;

    const client = createProtocolClient({
      baseUrl: "https://network.example.com",
      privateKey: instance.privateKey,
      fetch: fakeFetch,
    });
    const registered = await client.register({
      code: "REG-12345678",
      publicKey: instance.publicKey,
      appUrl: "https://rewards.example.com",
      name: "Example SaaS",
    });
    expect(registered).toEqual({
      instanceId: "ins_42",
      companyId: "cmp_42",
      productId: "prd_42",
      productSlug: "example-saas",
      companyName: "Example Company",
    });
    expect(client.instanceId).toBe("ins_42");
    expect(seen[0]?.headers.get(HEADERS.instanceId)).toBeNull();

    const product = {
      name: "Example SaaS",
      websiteUrl: "https://saas.example.com",
      logoUrl: "https://saas.example.com/logo.png",
      about: "Tools for independent businesses.",
    };
    await client.upsertProduct(product);
    expect(seen[1]?.path).toBe("/v1/product");
    expect(seen[1]?.body).toBe(JSON.stringify(product));
    expect(seen[1]?.headers.get(HEADERS.instanceId)).toBe("ins_42");

    await expect(client.pullApplications("0")).resolves.toEqual({ applications: [], cursor: "7" });
    expect(seen[2]?.path).toBe("/v1/applications?cursor=0");
    expect(seen[2]?.headers.get(HEADERS.instanceId)).toBe("ins_42");

    const wrongKey = await generateKeyPairStrings();
    const forged = createProtocolClient({
      baseUrl: "https://network.example.com",
      privateKey: wrongKey.privateKey,
      instanceId: "ins_42",
      fetch: fakeFetch,
    });
    await expect(forged.disconnect()).rejects.toBeInstanceOf(ProtocolError);
  });

  it("binds an OAuth exchange to one network product", async () => {
    const instance = await generateKeyPairStrings();
    const response = {
      instanceId: "ins_oauth",
      companyId: "cmp_oauth",
      productId: "prd_oauth",
      productSlug: "acme",
      companyName: "Acme Company",
      matchKey: "m".repeat(48),
    };
    const fakeFetch = (async () => Response.json(response)) as typeof fetch;
    const client = createProtocolClient({
      baseUrl: "https://network.example.com",
      privateKey: instance.privateKey,
      fetch: fakeFetch,
    });

    await expect(
      client.exchangeOAuth({
        code: "oauth_code_1234567890",
        codeVerifier: "v".repeat(48),
        publicKey: instance.publicKey,
        appUrl: "https://rewards.example.com",
        name: "Acme",
      }),
    ).resolves.toEqual(oauthExchangeResponseSchema.parse(response));
    expect(client.instanceId).toBe("ins_oauth");
  });
});
