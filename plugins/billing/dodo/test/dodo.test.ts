import { createHmac } from "node:crypto";
import { CLICK_METADATA_KEY } from "@betterrewards/core";
import { describe, expect, it } from "vitest";
import {
  classifyDodoEvent,
  CLICK_COOKIE,
  DODO_PROVIDER,
  DODO_REQUIRED_EVENTS,
  dodoCustomerKey,
  dodoIdFromKey,
  dodoPaymentKey,
  readClickId,
  referralMetadata,
  verifyDodoWebhook,
  withReferral,
  withReferralLink,
} from "../src/index";

const CLICK = "clk_0123456789abcdef0123456789abcdef";
const CLICK_2 = "clk_fedcba9876543210fedcba9876543210";
const SECRET = `whsec_${Buffer.from("dodo-webhook-secret-key").toString("base64")}`;
const NOW = new Date("2026-01-15T12:00:00Z");

function sign(
  body: string,
  input: { id: string; timestamp: number; secret?: string; rawKey?: Buffer },
) {
  const secret = input.secret ?? SECRET;
  const key =
    input.rawKey ?? Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  const signature = createHmac("sha256", key)
    .update(`${input.id}.${input.timestamp}.${body}`)
    .digest("base64");
  return `v1,${signature}`;
}

function headers(signature: string, id = "msg_1", timestamp = Math.floor(NOW.getTime() / 1000)) {
  return {
    "webhook-id": id,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": signature,
  };
}

describe("@betterrewards/dodo", () => {
  it("names its provider and required events", () => {
    expect(DODO_PROVIDER).toBe("dodo");
    expect(DODO_REQUIRED_EVENTS).toContain("payment.succeeded");
    expect(DODO_REQUIRED_EVENTS).toContain("refund.succeeded");
    expect(DODO_REQUIRED_EVENTS).toContain("dispute.opened");
    expect(DODO_REQUIRED_EVENTS).toContain("subscription.expired");
  });

  describe("signature verification", () => {
    const body = JSON.stringify({ type: "payment.succeeded", data: { payment_id: "pay_1" } });

    it("returns the webhook-id for a valid signature", async () => {
      const id = await verifyDodoWebhook({
        headers: headers(sign(body, { id: "msg_1", timestamp: Math.floor(NOW.getTime() / 1000) })),
        body,
        secret: SECRET,
        now: NOW,
      });
      expect(id).toBe("msg_1");
    });

    it("accepts a raw base64 secret and multiple rotated signatures", async () => {
      const timestamp = Math.floor(NOW.getTime() / 1000);
      const rawSecret = Buffer.from("legacy-secret").toString("base64");
      const other = sign(body, { id: "msg_1", timestamp, rawKey: Buffer.from("old-secret") });
      const good = sign(body, { id: "msg_1", timestamp, rawKey: Buffer.from("legacy-secret") });
      await expect(
        verifyDodoWebhook({
          headers: headers(`${other} ${good}`),
          body,
          secret: rawSecret,
          now: NOW,
        }),
      ).resolves.toBe("msg_1");
    });

    it("rejects a wrong secret, tampered body and missing header", async () => {
      const timestamp = Math.floor(NOW.getTime() / 1000);
      const good = sign(body, { id: "msg_1", timestamp });
      await expect(
        verifyDodoWebhook({
          headers: headers(good),
          body: `${body} `,
          secret: SECRET,
          now: NOW,
        }),
      ).rejects.toMatchObject({ code: "invalid_signature" });
      await expect(
        verifyDodoWebhook({
          headers: headers(good),
          body,
          secret: `whsec_${Buffer.from("other").toString("base64")}`,
          now: NOW,
        }),
      ).rejects.toMatchObject({ code: "invalid_signature" });
      await expect(
        verifyDodoWebhook({
          headers: { "webhook-id": "msg_1", "webhook-timestamp": String(timestamp) },
          body,
          secret: SECRET,
          now: NOW,
        }),
      ).rejects.toMatchObject({ code: "missing_header" });
    });

    it("rejects stale and future timestamps", async () => {
      for (const delta of [-301, 301]) {
        const timestamp = Math.floor(NOW.getTime() / 1000) + delta;
        const signature = sign(body, { id: "msg_1", timestamp });
        await expect(
          verifyDodoWebhook({
            headers: headers(signature, "msg_1", timestamp),
            body,
            secret: SECRET,
            now: NOW,
          }),
        ).rejects.toMatchObject({ code: "timestamp_out_of_tolerance" });
      }
    });
  });

  it("classifies handled and ignored event types", () => {
    expect(classifyDodoEvent("payment.succeeded")).toBe("payment_succeeded");
    expect(classifyDodoEvent("refund.succeeded")).toBe("refund_succeeded");
    expect(classifyDodoEvent("refund.failed")).toBe("refund_failed");
    expect(classifyDodoEvent("dispute.opened")).toBe("dispute_opened");
    expect(classifyDodoEvent("dispute.won")).toBe("dispute_won");
    expect(classifyDodoEvent("dispute.lost")).toBe("ignored");
    expect(classifyDodoEvent("subscription.plan_changed")).toBe("subscription_plan_changed");
    expect(classifyDodoEvent("subscription.expired")).toBe("subscription_ended");
    expect(classifyDodoEvent("subscription.cancelled")).toBe("subscription_ended");
    expect(classifyDodoEvent("subscription.renewed")).toBe("subscription_context");
    expect(classifyDodoEvent("subscription.active")).toBe("subscription_context");
    expect(classifyDodoEvent("payment.failed")).toBe("ignored");
    expect(classifyDodoEvent("payout.success")).toBe("ignored");
  });

  it("builds customer and payment keys and reads the id back", () => {
    expect(dodoCustomerKey("cus_1")).toBe("dodo:cus_1");
    expect(dodoPaymentKey("pay_1")).toBe("dodo:pay_1");
    expect(dodoIdFromKey("dodo:pay_1")).toBe("pay_1");
    expect(dodoIdFromKey("dodo:")).toBeNull();
    expect(dodoIdFromKey("stripe:pay_1")).toBeNull();
  });

  it("reads the click cookie, builds metadata and shapes checkout params and links", () => {
    expect(readClickId(`${CLICK_COOKIE}=${CLICK}; theme=dark`)).toBe(CLICK);
    expect(readClickId(`${CLICK_COOKIE}=not-a-click`)).toBeNull();
    expect(readClickId(`${CLICK_COOKIE}=${CLICK}`)).toBe(CLICK);
    expect(readClickId("theme=dark")).toBeNull();
    expect(readClickId(null)).toBeNull();
    expect(readClickId(`other=${encodeURIComponent(CLICK)}`)).toBeNull();

    expect(referralMetadata(CLICK)).toEqual({ [CLICK_METADATA_KEY]: CLICK });
    expect(referralMetadata(CLICK_2)).toEqual({ [CLICK_METADATA_KEY]: CLICK_2 });
    expect(referralMetadata("clk_short")).toEqual({});
    expect(referralMetadata(null)).toEqual({});

    const base = { product_cart: [{ product_id: "pdt_1", quantity: 1 }], metadata: { order: "1" } };
    expect(withReferral(base, CLICK)).toEqual({
      ...base,
      metadata: { order: "1", [CLICK_METADATA_KEY]: CLICK },
    });
    expect(withReferral(base, null)).toBe(base);
    expect(withReferralLink("https://test.checkout.dodopayments.com/buy/pdt_1", CLICK)).toBe(
      `https://test.checkout.dodopayments.com/buy/pdt_1?metadata_${CLICK_METADATA_KEY}=${CLICK}`,
    );
    expect(withReferralLink("https://example.com/buy?x=1", "not-a-click")).toBe(
      "https://example.com/buy?x=1",
    );
  });
});
