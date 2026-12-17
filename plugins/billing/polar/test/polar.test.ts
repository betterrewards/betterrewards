import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  classifyPolarEvent,
  CLICK_METADATA_KEY,
  POLAR_PROVIDER,
  POLAR_WEBHOOK_EVENTS,
  polarCustomerKey,
  polarPaymentKey,
  readClickId,
  referralMetadata,
  verifyPolarWebhook,
  withReferral,
} from "../src/index";

const CLICK = "clk_0123456789abcdef0123456789abcdef";
const NOW = new Date("2026-06-10T08:00:00.000Z");
const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const BODY = JSON.stringify({
  type: "order.paid",
  timestamp: NOW.toISOString(),
  api_version: "2026-10",
  data: { id: "ord_1" },
});
const ID = "evt_standard_1";
const TS = String(Math.floor(NOW.getTime() / 1000));

function signedHeaders(input: {
  body: string;
  secret: string;
  id: string;
  timestamp: number;
  key: "base64" | "utf8";
  extra?: string;
}): Headers {
  const encoded =
    input.key === "base64"
      ? input.secret.startsWith("whsec_")
        ? input.secret.slice("whsec_".length)
        : input.secret
      : input.secret;
  const key =
    input.key === "base64" ? Buffer.from(encoded, "base64") : Buffer.from(encoded, "utf8");
  const signature = createHmac("sha256", key)
    .update(`${input.id}.${input.timestamp}.${input.body}`)
    .digest("base64");
  return new Headers({
    "webhook-id": input.id,
    "webhook-timestamp": String(input.timestamp),
    "webhook-signature": input.extra ? `${input.extra} v1,${signature}` : `v1,${signature}`,
  });
}

describe("@betterrewards/polar", () => {
  it("names its provider, events and keys", () => {
    expect(POLAR_PROVIDER).toBe("polar");
    expect(POLAR_WEBHOOK_EVENTS).toEqual([
      "order.paid",
      "refund.created",
      "refund.updated",
      "dispute.created",
      "dispute.updated",
      "subscription.updated",
      "subscription.revoked",
    ]);
    expect(polarCustomerKey("cus_1")).toBe("polar:cus_1");
    expect(polarPaymentKey("ord_1")).toBe("polar:ord_1");
  });

  describe("classifier", () => {
    it("maps handled events and ignores everything else", () => {
      expect(classifyPolarEvent("order.paid")).toBe("order_paid");
      expect(classifyPolarEvent("refund.created")).toBe("refund");
      expect(classifyPolarEvent("refund.updated")).toBe("refund");
      expect(classifyPolarEvent("dispute.created")).toBe("dispute");
      expect(classifyPolarEvent("dispute.updated")).toBe("dispute");
      expect(classifyPolarEvent("subscription.updated")).toBe("subscription_updated");
      expect(classifyPolarEvent("subscription.revoked")).toBe("subscription_revoked");
      for (const type of [
        "order.created",
        "order.refunded",
        "subscription.canceled",
        "product.created",
        "unknown.event",
      ]) {
        expect(classifyPolarEvent(type)).toBe("ignored");
      }
    });
  });

  describe("verifyPolarWebhook", () => {
    it("accepts a Standard Webhooks signature (and rotation with several signatures)", async () => {
      const headers = signedHeaders({
        body: BODY,
        secret: SECRET,
        id: ID,
        timestamp: Number(TS),
        key: "base64",
      });
      await expect(
        verifyPolarWebhook({ headers, body: BODY, secret: SECRET, now: NOW }),
      ).resolves.toBe(ID);

      const rotated = signedHeaders({
        body: BODY,
        secret: SECRET,
        id: ID,
        timestamp: Number(TS),
        key: "base64",
        extra: `v1,${Buffer.alloc(32, 1).toString("base64")}`,
      });
      await expect(
        verifyPolarWebhook({ headers: rotated, body: BODY, secret: SECRET, now: NOW }),
      ).resolves.toBe(ID);
    });

    it("accepts Polar's legacy UTF-8 secret key automatically", async () => {
      const legacySecret = "whsec_legacy_polar_secret_1234567890";
      const headers = signedHeaders({
        body: BODY,
        secret: legacySecret,
        id: ID,
        timestamp: Number(TS),
        key: "utf8",
      });
      await expect(
        verifyPolarWebhook({ headers, body: BODY, secret: legacySecret, now: NOW }),
      ).resolves.toBe(ID);
    });

    it("rejects a wrong secret, a tampered body, missing headers and unsupported headers", async () => {
      const headers = signedHeaders({
        body: BODY,
        secret: SECRET,
        id: ID,
        timestamp: Number(TS),
        key: "base64",
      });
      await expect(
        verifyPolarWebhook({
          headers,
          body: BODY,
          secret: `whsec_${Buffer.alloc(32, 9).toString("base64")}`,
          now: NOW,
        }),
      ).rejects.toMatchObject({ code: "invalid_signature" });
      await expect(
        verifyPolarWebhook({
          headers,
          body: `${BODY} `,
          secret: SECRET,
          now: NOW,
        }),
      ).rejects.toMatchObject({ code: "invalid_signature" });
      await expect(
        verifyPolarWebhook({
          headers: new Headers({ "webhook-id": ID }),
          body: BODY,
          secret: SECRET,
          now: NOW,
        }),
      ).rejects.toMatchObject({ code: "missing_header" });
      await expect(
        verifyPolarWebhook({
          headers: new Headers({
            "webhook-id": ID,
            "webhook-timestamp": "abc",
            "webhook-signature": "v1,abc",
          }),
          body: BODY,
          secret: SECRET,
          now: NOW,
        }),
      ).rejects.toMatchObject({ code: "invalid_timestamp" });
      // An empty signature list still fails as an invalid signature, not a secret error.
      await expect(
        verifyPolarWebhook({
          headers: new Headers({
            "webhook-id": ID,
            "webhook-timestamp": TS,
            "webhook-signature": "v2,abc",
          }),
          body: BODY,
          secret: SECRET,
          now: NOW,
        }),
      ).rejects.toMatchObject({ code: "invalid_signature" });
    });

    it("rejects stale and future timestamps without retrying the legacy key", async () => {
      const old = new Date(NOW.getTime() - 10 * 60 * 1000);
      const stale = signedHeaders({
        body: BODY,
        secret: SECRET,
        id: ID,
        timestamp: Math.floor(old.getTime() / 1000),
        key: "base64",
      });
      await expect(
        verifyPolarWebhook({ headers: stale, body: BODY, secret: SECRET, now: NOW }),
      ).rejects.toMatchObject({ code: "timestamp_out_of_tolerance" });
      const future = signedHeaders({
        body: BODY,
        secret: SECRET,
        id: ID,
        timestamp: Math.floor((NOW.getTime() + 10 * 60 * 1000) / 1000),
        key: "base64",
      });
      await expect(
        verifyPolarWebhook({ headers: future, body: BODY, secret: SECRET, now: NOW }),
      ).rejects.toMatchObject({ code: "timestamp_out_of_tolerance" });
    });
  });

  describe("referral helpers", () => {
    it("reads the click id from the cookie exactly like the Stripe helper", () => {
      expect(readClickId(`theme=dark; betterrewards_referral=${CLICK}; other=1`)).toBe(CLICK);
      expect(readClickId(`betterrewards_referral=${encodeURIComponent(CLICK)}`)).toBe(CLICK);
      expect(readClickId("betterrewards_referral=not-a-click")).toBeNull();
      expect(readClickId("other=abc")).toBeNull();
      expect(readClickId("malformed")).toBeNull();
      expect(readClickId(undefined)).toBeNull();
      expect(readClickId(`betterrewards_referral=${encodeURIComponent("%E0%A4%A")}`)).toBeNull();
    });

    it("builds metadata only for valid click ids", () => {
      expect(referralMetadata(CLICK)).toEqual({ [CLICK_METADATA_KEY]: CLICK });
      expect(referralMetadata("not-a-click")).toEqual({});
      expect(referralMetadata(null)).toEqual({});
      expect(referralMetadata(undefined)).toEqual({});
    });

    it("adds the click id to both checkout metadata fields and keeps existing values", () => {
      const params = {
        products: ["prod_1"],
        metadata: { source: "site" },
        customer_metadata: { tier: "pro" },
      };
      expect(withReferral(params, CLICK)).toEqual({
        products: ["prod_1"],
        metadata: { source: "site", [CLICK_METADATA_KEY]: CLICK },
        customer_metadata: { tier: "pro", [CLICK_METADATA_KEY]: CLICK },
      });
      expect(withReferral({ products: ["prod_1"] }, CLICK)).toEqual({
        products: ["prod_1"],
        metadata: { [CLICK_METADATA_KEY]: CLICK },
        customer_metadata: { [CLICK_METADATA_KEY]: CLICK },
      });
      const untouched = { products: ["prod_1"] };
      expect(withReferral(untouched, "bad")).toBe(untouched);
      expect(withReferral(untouched, null)).toBe(untouched);
    });
  });
});
