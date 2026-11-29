import { generateKeyPairSync, verify as cryptoVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  APPLE_PRODUCTION_API_BASE,
  APPLE_SANDBOX_API_BASE,
  AppleAppStoreApiError,
  AppleJwsVerificationError,
  appAccountTokenToClickId,
  appleCustomerKey,
  appleMilliunitsToMinor,
  applePaymentKey,
  classifyAppleNotification,
  classifyAppleTransaction,
  clickIdToAppAccountToken,
  createAppleApiJwt,
  createAppleAppStoreClient,
  isAppAccountToken,
  signApplePromotionalOffer,
  verifyAppleNotificationV2,
} from "../src/index";
import { createTestAppleChain } from "./x509-helper";

describe("@betterrewards/apple-iap helpers", () => {
  it("validates StoreKit 2 appAccountToken UUIDs and converts clickId losslessly", () => {
    const clickId = "clk_0123456789abcdef0123456789abcdef";
    const token = clickIdToAppAccountToken(clickId);
    expect(token).toBe("01234567-89ab-cdef-0123-456789abcdef");
    expect(isAppAccountToken(token)).toBe(true);
    expect(isAppAccountToken("not-a-uuid")).toBe(false);
    expect(appAccountTokenToClickId(token!.toUpperCase())).toBe(clickId);
    expect(clickIdToAppAccountToken("not_a_click")).toBeNull();
    expect(appAccountTokenToClickId("not-a-uuid")).toBeNull();
  });

  it("formats deterministic keys and converts currency-aware milliunits to minor units", () => {
    expect(applePaymentKey("2000000123456789")).toBe("apple:2000000123456789");
    expect(appleCustomerKey("2000000000000001")).toBe("apple:2000000000000001");
    expect(appleMilliunitsToMinor(9990, "USD")).toBe(999);
    expect(appleMilliunitsToMinor(19900, "eur")).toBe(1990);
    expect(appleMilliunitsToMinor(1_000_000, "JPY")).toBe(1000);
    expect(appleMilliunitsToMinor(5000, "KWD")).toBe(5000);
  });

  it("classifies App Store Server Notifications V2 into ledger actions", () => {
    expect(classifyAppleNotification("TEST")).toBe("test");
    expect(classifyAppleNotification("SUBSCRIBED")).toBe("earning");
    expect(classifyAppleNotification("DID_RENEW")).toBe("earning");
    expect(classifyAppleNotification("ONE_TIME_CHARGE")).toBe("earning");
    expect(classifyAppleNotification("REFUND")).toBe("reversal");
    expect(classifyAppleNotification("REVOKE")).toBe("reversal");
    expect(classifyAppleNotification("EXPIRED")).toBe("subscription_ended");
    expect(classifyAppleNotification("PRICE_INCREASE")).toBe("ignore");
  });
});

describe("@betterrewards/apple-iap JWS x5c verification", () => {
  it("verifies a valid 3-tier x5c notification chain and decodes nested transaction + renewal", () => {
    const chain = createTestAppleChain();
    const clickId = "clk_0123456789abcdef0123456789abcdef";
    const appAccountToken = clickIdToAppAccountToken(clickId)!;

    const signedTransactionInfo = chain.signJws({
      transactionId: "2000000111111111",
      originalTransactionId: "2000000111111111",
      bundleId: "com.hardhackerlabs.murmur",
      productId: "com.hardhackerlabs.murmur.pro.monthly",
      appAccountToken,
      price: 9990,
      currency: "USD",
      environment: "Sandbox",
      purchaseDate: 1_795_000_000_000,
    });

    const signedRenewalInfo = chain.signJws({
      originalTransactionId: "2000000111111111",
      autoRenewStatus: 1,
      environment: "Sandbox",
    });

    const signedPayload = chain.signJws({
      notificationType: "SUBSCRIBED",
      subtype: "INITIAL_BUY",
      notificationUUID: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      version: "2.0",
      signedDate: 1_795_000_005_000,
      data: {
        bundleId: "com.hardhackerlabs.murmur",
        environment: "Sandbox",
        signedTransactionInfo,
        signedRenewalInfo,
      },
    });

    const verified = verifyAppleNotificationV2(signedPayload, {
      trustedRootFingerprints: [chain.rootFingerprint],
      expectedBundleId: "com.hardhackerlabs.murmur",
      expectedEnvironment: "Sandbox",
    });

    expect(verified.notification.notificationType).toBe("SUBSCRIBED");
    expect(verified.notification.notificationUUID).toBe("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    expect(verified.environment).toBe("Sandbox");
    expect(verified.bundleId).toBe("com.hardhackerlabs.murmur");
    expect(verified.transaction?.transactionId).toBe("2000000111111111");
    expect(verified.transaction?.appAccountToken).toBe(appAccountToken);
    expect(verified.transaction?.price).toBe(9990);
    expect(verified.renewalInfo?.autoRenewStatus).toBe(1);
  });

  it("rejects untrusted root CAs, tampered payloads, wrong bundleId, wrong env, and expired certs", () => {
    const chain = createTestAppleChain();
    const signedPayload = chain.signJws({
      notificationType: "TEST",
      notificationUUID: "11111111-2222-3333-4444-555555555555",
      data: { bundleId: "com.hardhackerlabs.murmur", environment: "Sandbox" },
    });

    // Rejects when anchored to real Apple Root CA (our test root is untrusted by default)
    expect(() => verifyAppleNotificationV2(signedPayload)).toThrowError(AppleJwsVerificationError);

    // Rejects tampered payload
    const [h, , s] = signedPayload.split(".");
    const tamperedBody = Buffer.from(
      JSON.stringify({
        notificationType: "SUBSCRIBED",
        notificationUUID: "11111111-2222-3333-4444-555555555555",
      }),
    ).toString("base64url");
    expect(() =>
      verifyAppleNotificationV2(`${h}.${tamperedBody}.${s}`, {
        trustedRootFingerprints: [chain.rootFingerprint],
      }),
    ).toThrowError(/signature is invalid/i);

    // Rejects mismatched bundleId
    expect(() =>
      verifyAppleNotificationV2(signedPayload, {
        trustedRootFingerprints: [chain.rootFingerprint],
        expectedBundleId: "com.other.app",
      }),
    ).toThrowError(/bundleId/i);

    // Rejects mismatched environment (e.g. Sandbox webhook delivered to Production mode)
    expect(() =>
      verifyAppleNotificationV2(signedPayload, {
        trustedRootFingerprints: [chain.rootFingerprint],
        expectedEnvironment: "Production",
      }),
    ).toThrowError(/environment/i);

    // Rejects expired certificates
    const expiredChain = createTestAppleChain({
      notBefore: new Date(Date.now() - 48 * 60 * 60 * 1000),
      notAfter: new Date(Date.now() - 24 * 60 * 60 * 1000),
    });
    const expiredJws = expiredChain.signJws({
      notificationType: "TEST",
      notificationUUID: "11111111-2222-3333-4444-555555555556",
    });
    expect(() =>
      verifyAppleNotificationV2(expiredJws, {
        trustedRootFingerprints: [expiredChain.rootFingerprint],
      }),
    ).toThrowError(/validity window/i);
  });
});

describe("@betterrewards/apple-iap App Store Server API client", () => {
  it("signs a valid ES256 JWT and calls sandbox / production endpoints", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    const jwt = createAppleApiJwt(
      {
        keyId: "HGQ5L79GPT",
        issuerId: "2721d40f-17b2-4792-8b93-8cde24d66872",
        bundleId: "com.hardhackerlabs.murmur",
        privateKeyPem: privateKeyPem.replaceAll("\n", "\\n"),
      },
      { nowSeconds: 1_795_000_000, ttlSeconds: 300 },
    );

    const [h, p, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h!, "base64url").toString("utf8"))).toEqual({
      alg: "ES256",
      kid: "HGQ5L79GPT",
      typ: "JWT",
    });
    expect(JSON.parse(Buffer.from(p!, "base64url").toString("utf8"))).toEqual({
      iss: "2721d40f-17b2-4792-8b93-8cde24d66872",
      iat: 1_795_000_000,
      exp: 1_795_000_300,
      aud: "appstoreconnect-v1",
      bid: "com.hardhackerlabs.murmur",
    });
    expect(
      cryptoVerify(
        "sha256",
        Buffer.from(`${h}.${p}`, "ascii"),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(s!, "base64url"),
      ),
    ).toBe(true);

    const requested: string[] = [];
    const client = createAppleAppStoreClient({
      keyId: "HGQ5L79GPT",
      issuerId: "2721d40f-17b2-4792-8b93-8cde24d66872",
      bundleId: "com.hardhackerlabs.murmur",
      privateKeyPem,
      environment: "Sandbox",
      fetch: async (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        requested.push(url);
        if (url.endsWith("/inApps/v1/transactions/0")) {
          return new Response(
            JSON.stringify({ errorCode: 4000006, errorMessage: "Invalid transaction id." }),
            { status: 400 },
          );
        }
        if (url.endsWith("/inApps/v1/notifications/test")) {
          return new Response(JSON.stringify({ testNotificationToken: "tok_test_123" }), {
            status: 200,
          });
        }
        if (url.includes("/inApps/v1/notifications/history")) {
          const hasPage = url.includes("paginationToken=page_2");
          return new Response(
            JSON.stringify({
              paginationToken: hasPage ? "" : "page_2",
              hasMore: !hasPage,
              notificationHistory: [
                {
                  signedPayload: hasPage ? "jws.page2.sig" : "jws.page1.sig",
                  sendAttempts: [{ attemptDate: 1_795_000_000_000, sendAttemptResult: "SUCCESS" }],
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("Unauthorized", { status: 401 });
      },
    });

    expect(client.baseUrl).toBe(APPLE_SANDBOX_API_BASE);
    expect(await client.verifyCredentials()).toEqual({
      authenticated: true,
      environment: "Sandbox",
      bundleId: "com.hardhackerlabs.murmur",
    });
    expect(await client.requestTestNotification()).toEqual({
      testNotificationToken: "tok_test_123",
    });
    const page1 = await client.getNotificationHistory({
      startDate: 1_794_000_000_000,
      endDate: 1_795_000_000_000,
    });
    expect(page1).toMatchObject({
      hasMore: true,
      paginationToken: "page_2",
      notificationHistory: [{ signedPayload: "jws.page1.sig" }],
    });
    const page2 = await client.getNotificationHistory({
      startDate: 1_794_000_000_000,
      endDate: 1_795_000_000_000,
      paginationToken: "page_2",
    });
    expect(page2).toMatchObject({
      hasMore: false,
      paginationToken: null,
      notificationHistory: [{ signedPayload: "jws.page2.sig" }],
    });
    expect(requested).toEqual([
      `${APPLE_SANDBOX_API_BASE}/inApps/v1/transactions/0`,
      `${APPLE_SANDBOX_API_BASE}/inApps/v1/notifications/test`,
      `${APPLE_SANDBOX_API_BASE}/inApps/v1/notifications/history`,
      `${APPLE_SANDBOX_API_BASE}/inApps/v1/notifications/history?paginationToken=page_2`,
    ]);

    expect(classifyAppleTransaction({ inAppOwnershipType: "PURCHASED" })).toBe("earning");
    expect(classifyAppleTransaction({ inAppOwnershipType: "FAMILY_SHARED" })).toBe("ignore");
    expect(
      classifyAppleTransaction({ inAppOwnershipType: "PURCHASED", revocationDate: 1_795_000_000 }),
    ).toBe("reversal");

    const prodClient = createAppleAppStoreClient({
      keyId: "HGQ5L79GPT",
      issuerId: "2721d40f-17b2-4792-8b93-8cde24d66872",
      bundleId: "com.hardhackerlabs.murmur",
      privateKeyPem,
      environment: "Production",
      fetch: async () => new Response("Unauthorized", { status: 401 }),
    });
    expect(prodClient.baseUrl).toBe(APPLE_PRODUCTION_API_BASE);
    await expect(prodClient.verifyCredentials()).rejects.toThrowError(AppleAppStoreApiError);
  });

  it("signs StoreKit 2 Promotional Offers with ASN.1 DER ECDSA-SHA256 and invisible separator", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    const signed = signApplePromotionalOffer({
      bundleId: "com.hardhackerlabs.murmur",
      keyId: "HGQ5L79GPT",
      privateKeyPem,
      productId: "com.hardhackerlabs.murmur.pro.monthly",
      offerId: "partner_20_off",
      appAccountToken: "01234567-89AB-CDEF-0123-456789ABCDEF",
      nonce: "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE",
      timestamp: 1_795_000_000_000,
    });

    expect(signed.appAccountToken).toBe("01234567-89ab-cdef-0123-456789abcdef");
    expect(signed.nonce).toBe("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");

    const expectedPayload = [
      "com.hardhackerlabs.murmur",
      "HGQ5L79GPT",
      "com.hardhackerlabs.murmur.pro.monthly",
      "partner_20_off",
      "01234567-89ab-cdef-0123-456789abcdef",
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      "1795000000000",
    ].join("\u2063");

    expect(
      cryptoVerify(
        "sha256",
        Buffer.from(expectedPayload, "utf8"),
        { key: publicKey, dsaEncoding: "der" },
        Buffer.from(signed.signature, "base64"),
      ),
    ).toBe(true);
  });
});
