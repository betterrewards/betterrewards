import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  classifyWaffoEventType,
  importRsaKey,
  isWaffoTestEvent,
  readClickId,
  referralMetadata,
  rsaKeyBytes,
  verifyWaffoWebhook,
  WAFFO_PUBLIC_KEYS,
  WAFFO_REQUIRED_EVENTS,
  waffoAmountMinor,
  waffoCustomerKey,
  waffoDisputeReturned,
  waffoEventKey,
  waffoPaymentAmounts,
  waffoRefundAmounts,
  withReferral,
} from "../src/index";

const CLICK = "clk_0123456789abcdef0123456789abcdef";
const NOW = new Date("2026-06-10T12:00:00.000Z");

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    privateKey,
  };
}
const test = keyPair();
const prod = keyPair();
const publicKeys = { test: test.publicPem, prod: prod.publicPem };

function signed(body: string, key = test.privateKey, at = NOW) {
  const t = at.getTime();
  const signature = sign("RSA-SHA256", Buffer.from(`${t}.${body}`), key).toString("base64");
  return { "x-waffo-signature": `t=${t},v1=${signature}` };
}

const fingerprint = (key: string) => createHash("sha256").update(rsaKeyBytes(key)).digest("hex");

const minutes = (count: number) => new Date(NOW.getTime() + count * 60_000);

describe("@betterrewards/waffo signatures", () => {
  const body = JSON.stringify({ id: "PAY_1" });

  it("carries the keys that verified real deliveries (test) and that Waffo's SDK ships", () => {
    expect(fingerprint(WAFFO_PUBLIC_KEYS.test)).toBe(
      "e39c3c78806dfc0f56b6debfb1fad650fa341fc671a4fb4900e8e263bbdf914b",
    );
    expect(fingerprint(WAFFO_PUBLIC_KEYS.prod)).toBe(
      "24c177484bca4ab317da97af17b41276123f11950582d3639ad5868ce3d591ee",
    );
  });

  it("refuses a body that was changed", async () => {
    await expect(
      verifyWaffoWebhook({ headers: signed(body), body: `${body} `, publicKeys, now: NOW }),
    ).rejects.toMatchObject({ code: "invalid_signature" });
  });

  it("tells which environment signed", async () => {
    const verify = (headers: Record<string, string>) =>
      verifyWaffoWebhook({ headers, body, publicKeys, now: NOW });
    await expect(verify(signed(body))).resolves.toBe("test");
    await expect(verify(signed(body, prod.privateKey))).resolves.toBe("prod");
    await expect(verify(signed(body, keyPair().privateKey))).rejects.toThrow("Invalid");
  });

  it("refuses missing, malformed, old and future signatures", async () => {
    const verify = (headers: Record<string, string>) =>
      verifyWaffoWebhook({ headers, body, publicKeys, now: NOW });
    await expect(verify({})).rejects.toThrow("Missing");
    await expect(verify({ "x-waffo-signature": "v1=abc" })).rejects.toThrow("Malformed");
    await expect(verify(signed(body, test.privateKey, minutes(-46)))).rejects.toThrow("Stale");
    await expect(verify(signed(body, test.privateKey, minutes(2)))).rejects.toThrow("Stale");
    // Retries keep the first timestamp.
    await expect(verify(signed(body, test.privateKey, minutes(-40)))).resolves.toBe("test");
  });

  it("reads keys as PEM, bare Base64 or with escaped line breaks", async () => {
    const bare = test.privatePem.replace(/-----[^-]+-----|\s/g, "");
    expect(rsaKeyBytes(bare)).toEqual(rsaKeyBytes(test.privatePem));
    expect(rsaKeyBytes(test.privatePem.replaceAll("\n", "\\n"))).toEqual(rsaKeyBytes(bare));
    await expect(importRsaKey(bare, "sign")).resolves.toBeDefined();
    expect(() => rsaKeyBytes("not a key!")).toThrow("Not a Base64 or PEM key");
    for (const key of Object.values(WAFFO_PUBLIC_KEYS)) {
      await expect(importRsaKey(key, "verify")).resolves.toBeDefined();
    }
  });
});

describe("@betterrewards/waffo events", () => {
  it("classifies every event it asks for and ignores the rest", () => {
    for (const event of WAFFO_REQUIRED_EVENTS) {
      expect(classifyWaffoEventType(event)).not.toBe("ignored");
    }
    for (const event of ["subscription.canceling", "refund.failed", "constructor"]) {
      expect(classifyWaffoEventType(event)).toBe("ignored");
    }
  });

  it("recognizes the dashboard's test events", () => {
    expect(isWaffoTestEvent({ productName: "[TEST] Webhook Verification" })).toBe(true);
    expect(isWaffoTestEvent({ productName: "Pro" })).toBe(false);
    expect(isWaffoTestEvent({})).toBe(false);
  });

  it("keys a customer by a hash of the email, from the address or the customer id", () => {
    const key = waffoCustomerKey("Buyer@Example.com");
    expect(key).toMatch(/^waffo:[0-9a-f]{32}$/);
    const id = `cus_${Buffer.from("buyer@example.com").toString("base64")}`;
    expect(waffoCustomerKey(id)).toBe(key);
    expect(waffoCustomerKey("other@example.com")).not.toBe(key);
    expect(waffoCustomerKey("")).toBeNull();
    expect(waffoCustomerKey("cus_123")).toBeNull();
  });

  it("keys an event by its type, because an event id is only unique within it", () => {
    expect(waffoEventKey("subscription.activated", "ORD_1")).not.toBe(
      waffoEventKey("subscription.canceled", "ORD_1"),
    );
  });
});

describe("@betterrewards/waffo amounts", () => {
  it("reads display amounts in minor units", () => {
    expect(waffoAmountMinor("15.20", "USD")).toBe(1520);
    expect(waffoAmountMinor("4500", "JPY")).toBe(4500);
    expect(waffoAmountMinor("4500.00", "jpy")).toBe(4500);
    expect(waffoAmountMinor("abc", "USD")).toBeNull();
    expect(waffoAmountMinor(null, "USD")).toBeNull();
  });

  it("takes the tax inside the charge, scaled when less than the list total was charged", () => {
    const listPrice = { total: "12.10", taxAmount: "2.10" };
    expect(waffoPaymentAmounts({ chargedAmount: "12.10", listPrice }, "USD")).toEqual({
      grossMinor: 1210,
      taxMinor: 210,
    });
    expect(waffoPaymentAmounts({ chargedAmount: "6.05", listPrice }, "USD")).toEqual({
      grossMinor: 605,
      taxMinor: 105,
    });
    expect(waffoPaymentAmounts({ amount: "10.00" }, "USD")).toEqual({
      grossMinor: 1000,
      taxMinor: 0,
    });
    expect(waffoPaymentAmounts({}, "USD")).toBeNull();
  });

  it("nets the tax out of a refund and never refunds more than was paid", () => {
    const paid = {
      originalChargedAmount: "12.10",
      originalPayment: { total: "12.10", taxAmount: "2.10" },
    };
    expect(waffoRefundAmounts({ ...paid, refundedAmount: "2.42" }, "USD")).toEqual({
      netRefundMinor: 200,
      netPaidMinor: 1000,
    });
    expect(waffoRefundAmounts({ ...paid, refundedAmount: "12.10" }, "USD")).toEqual({
      netRefundMinor: 1000,
      netPaidMinor: 1000,
    });
    // Reported once by the test environment for a refund of $9.80 of a $49.00 payment.
    expect(
      waffoRefundAmounts({ refundedAmount: "98.00", originalChargedAmount: "49.00" }, "USD"),
    ).toEqual({ netRefundMinor: 4900, netPaidMinor: 4900 });
    expect(waffoRefundAmounts({ refundedAmount: "1.00" }, "USD")).toBeNull();
  });

  it("knows when a chargeback's money came back", () => {
    for (const status of ["Won", "WITHDRAWN", "settled"]) {
      expect(waffoDisputeReturned(status)).toBe(true);
    }
    for (const status of ["Lost", "Accepted", "Under review", null]) {
      expect(waffoDisputeReturned(status)).toBe(false);
    }
  });
});

describe("@betterrewards/waffo checkout", () => {
  it("reads the click from the cookie and adds it to the metadata", () => {
    expect(readClickId(`a=1; betterrewards_referral=${CLICK}`)).toBe(CLICK);
    expect(readClickId("betterrewards_referral=nonsense")).toBeNull();
    expect(readClickId(null)).toBeNull();
    expect(referralMetadata(CLICK)).toEqual({ betterrewards_referral: CLICK });
    expect(referralMetadata(null)).toEqual({});
    const params = { productId: "PROD_1", metadata: { plan: "pro" } };
    expect(withReferral(params, CLICK)).toEqual({
      productId: "PROD_1",
      metadata: { plan: "pro", betterrewards_referral: CLICK },
    });
    expect(withReferral(params, null)).toBe(params);
  });
});
