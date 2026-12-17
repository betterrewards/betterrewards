import { describe, expect, it } from "vitest";
import {
  classifyCreemEventType,
  CLICK_COOKIE,
  computeCreemSignature,
  CREEM_PROVIDER,
  CREEM_REQUIRED_EVENTS,
  CREEM_SIGNATURE_HEADER,
  CreemWebhookError,
  creemCustomerKey,
  creemEnvironment,
  creemEventKey,
  creemNetPaidMinor,
  creemNetReversalMinor,
  creemPaymentKey,
  creemTrialPaymentKey,
  readClickId,
  referralMetadata,
  verifyCreemWebhookSignature,
  withReferral,
} from "../src/index";

const SECRET = "whsec_creem_test_secret";
const CLICK = "clk_0123456789abcdef0123456789abcdef";

const sign = (value: string, secret = SECRET) => computeCreemSignature(value, secret);
const signatureError = (input: Parameters<typeof verifyCreemWebhookSignature>[0]) => {
  try {
    verifyCreemWebhookSignature(input);
    return null;
  } catch (error) {
    return error;
  }
};

describe("@betterrewards/creem", () => {
  it("names its provider and handled events", () => {
    expect(CREEM_PROVIDER).toBe("creem");
    expect(CREEM_SIGNATURE_HEADER).toBe("creem-signature");
    expect(CREEM_REQUIRED_EVENTS).toContain("checkout.completed");
    expect(CREEM_REQUIRED_EVENTS).toContain("subscription.paid");
    expect(CREEM_REQUIRED_EVENTS).toContain("refund.created");
    expect(CREEM_REQUIRED_EVENTS).toContain("dispute.created");
  });

  describe("signatures", () => {
    const body = JSON.stringify({ id: "evt_1", eventType: "checkout.completed" });
    it("accepts the hex HMAC-SHA256 of the raw body", () => {
      const headers = new Headers({ "creem-signature": sign(body) });
      expect(verifyCreemWebhookSignature({ headers, body, secret: SECRET })).toBe(true);
      // Header names are case-insensitive and hex may be upper case.
      expect(
        verifyCreemWebhookSignature({
          headers: { "CREEM-SIGNATURE": sign(body).toUpperCase() },
          body,
          secret: SECRET,
        }),
      ).toBe(true);
    });

    it("rejects a wrong secret, a tampered body, a missing or empty header and a malformed header", () => {
      const signature = sign(body);
      for (const input of [
        { headers: new Headers({ "creem-signature": signature }), body, secret: "other" },
        {
          headers: new Headers({ "creem-signature": signature }),
          body: `${body} `,
          secret: SECRET,
        },
        { headers: new Headers(), body, secret: SECRET },
        { headers: new Headers({ "creem-signature": "   " }), body, secret: SECRET },
        { headers: new Headers({ "creem-signature": "not-hex" }), body, secret: SECRET },
        { headers: new Headers({ "creem-signature": signature }), body, secret: "   " },
      ]) {
        expect(() => verifyCreemWebhookSignature(input)).toThrow(CreemWebhookError);
        expect(signatureError(input)).toMatchObject({ code: "invalid_signature" });
      }
    });

    it("has no signed timestamp: an old body still verifies (dedupe is the replay guard)", () => {
      const old = JSON.stringify({
        id: "evt_old",
        eventType: "checkout.completed",
        created_at: 1,
      });
      expect(
        verifyCreemWebhookSignature({
          headers: new Headers({ "creem-signature": sign(old) }),
          body: old,
          secret: SECRET,
        }),
      ).toBe(true);
    });
  });

  it("classifies every handled event and ignores the rest", () => {
    expect(classifyCreemEventType("checkout.completed")).toBe("checkout_completed");
    expect(classifyCreemEventType("subscription.paid")).toBe("subscription_paid");
    expect(classifyCreemEventType("subscription.trialing")).toBe("subscription_trialing");
    expect(classifyCreemEventType("subscription.update")).toBe("subscription_update");
    expect(classifyCreemEventType("subscription.canceled")).toBe("subscription_ended");
    expect(classifyCreemEventType("subscription.expired")).toBe("subscription_ended");
    expect(classifyCreemEventType("refund.created")).toBe("refund");
    expect(classifyCreemEventType("dispute.created")).toBe("dispute");
    for (const type of [
      "subscription.active",
      "subscription.paused",
      "subscription.scheduled_cancel",
      "subscription.past_due",
      "subscription.unpaid",
      "credits.granted",
      "something.else",
    ]) {
      expect(classifyCreemEventType(type)).toBe("ignored");
    }
  });

  it("builds provider-prefixed keys and derives the environment", () => {
    expect(creemCustomerKey("cust_1")).toBe("creem:cust_1");
    expect(creemPaymentKey("tran_1")).toBe("creem:tran_1");
    expect(creemTrialPaymentKey("sub_1")).toBe("creem:trial:sub_1");
    expect(creemEventKey("evt_1")).toBe("creem:evt_1");
    expect(creemEnvironment("prod", "sandbox")).toBe("Production");
    expect(creemEnvironment("live", "sandbox")).toBe("Production");
    expect(creemEnvironment("test", "live")).toBe("Sandbox");
    expect(creemEnvironment("sandbox", "live")).toBe("Sandbox");
    expect(creemEnvironment("local", "live")).toBe("Sandbox");
    expect(creemEnvironment(null, "live")).toBe("Production");
    expect(creemEnvironment(undefined, "sandbox")).toBe("Sandbox");
  });

  it("computes pre-tax paid revenue and pre-tax refund/dispute shares", () => {
    expect(creemNetPaidMinor(1210, 210)).toBe(1000);
    expect(creemNetPaidMinor(1000, null)).toBe(1000);
    expect(creemNetPaidMinor(0, 0)).toBe(0);
    expect(creemNetPaidMinor(null, 10)).toBe(0);
    expect(creemNetPaidMinor(100, 500)).toBe(0);
    // Full gross refund/dispute gives the whole net amount.
    expect(creemNetReversalMinor({ grossAmount: 1210, amountPaid: 1210, taxAmount: 210 })).toBe(
      1000,
    );
    // Half refund scales its tax share.
    expect(creemNetReversalMinor({ grossAmount: 605, amountPaid: 1210, taxAmount: 210 })).toBe(500);
    // No tax is subtracted when there is none.
    expect(creemNetReversalMinor({ grossAmount: 500, amountPaid: 1000, taxAmount: 0 })).toBe(500);
    // Zero/missing amounts never reverse anything.
    expect(creemNetReversalMinor({ grossAmount: 0, amountPaid: 1210, taxAmount: 210 })).toBe(0);
    expect(creemNetReversalMinor({ grossAmount: null, amountPaid: 1210, taxAmount: 210 })).toBe(0);
    expect(creemNetReversalMinor({ grossAmount: 100, amountPaid: 0, taxAmount: 0 })).toBe(0);
    expect(creemNetReversalMinor({ grossAmount: 100, amountPaid: 0, taxAmount: 0 })).toBe(0);
    expect(creemNetReversalMinor({ grossAmount: 100, amountPaid: 100, taxAmount: 100 })).toBe(0);
  });

  it("reads the click cookie exactly like the Stripe helpers", () => {
    expect(readClickId(`${CLICK_COOKIE}=${CLICK}`)).toBe(CLICK);
    expect(readClickId(`theme=dark; ${CLICK_COOKIE}=${encodeURIComponent(CLICK)}; x=1`)).toBe(
      CLICK,
    );
    expect(readClickId("theme=dark")).toBeNull();
    expect(readClickId(`${CLICK_COOKIE}=clk_short`)).toBeNull();
    expect(readClickId(null)).toBeNull();
    expect(readClickId(undefined)).toBeNull();
    expect(readClickId(CLICK_COOKIE)).toBeNull();
  });

  it("adds the click id to Creem checkout metadata and customer metadata", () => {
    expect(referralMetadata(CLICK)).toEqual({ betterrewards_referral: CLICK });
    expect(referralMetadata("nope")).toEqual({});
    expect(referralMetadata(null)).toEqual({});

    const params = { product_id: "prod_1", metadata: { userId: "u_1" } };
    expect(withReferral(params, CLICK)).toEqual({
      product_id: "prod_1",
      metadata: { userId: "u_1", betterrewards_referral: CLICK },
    });
    expect(withReferral(params, "bad")).toBe(params);
    expect(withReferral({ product_id: "prod_1" }, null)).toEqual({ product_id: "prod_1" });
  });
});
