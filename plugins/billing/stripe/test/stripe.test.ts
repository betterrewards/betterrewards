import { describe, expect, it } from "vitest";
import { classifyStripeEventType, readClickId, referralMetadata, withReferral } from "../src/index";

const clickId = "clk_0123456789abcdef0123456789abcdef";

describe("@betterrewards/stripe helpers", () => {
  it("reads the click id cookie and ignores anything else", () => {
    expect(readClickId(`theme=dark; betterrewards_referral=${clickId}; other=1`)).toBe(clickId);
    expect(readClickId("betterrewards_referral=not-a-click")).toBeNull();
    expect(readClickId(undefined)).toBeNull();
  });

  it("builds customer metadata for signup", () => {
    expect(referralMetadata(clickId)).toEqual({ betterrewards_referral: clickId });
    expect(referralMetadata(null)).toEqual({});
  });

  it("adds the reference to Checkout Session params without overwriting yours", () => {
    expect(withReferral({ mode: "subscription", metadata: { plan: "pro" } }, clickId)).toEqual({
      mode: "subscription",
      client_reference_id: clickId,
      metadata: { plan: "pro", betterrewards_referral: clickId },
      subscription_data: { metadata: { betterrewards_referral: clickId } },
    });
    expect(withReferral({ mode: "payment", client_reference_id: "user_1" }, clickId)).toMatchObject(
      {
        client_reference_id: "user_1",
        metadata: { betterrewards_referral: clickId },
      },
    );
    const params = { mode: "payment" };
    expect(withReferral(params, null)).toBe(params);
  });
});

describe("classifyStripeEventType", () => {
  it("maps the events the instance handles", () => {
    expect(classifyStripeEventType("checkout.session.completed")).toBe("checkout_completed");
    expect(classifyStripeEventType("checkout.session.async_payment_succeeded")).toBe(
      "checkout_completed",
    );
    expect(classifyStripeEventType("invoice.paid")).toBe("invoice_paid");
    expect(classifyStripeEventType("payment_intent.succeeded")).toBe("payment_intent_succeeded");
    expect(classifyStripeEventType("charge.refunded")).toBe("charge_refunded");
    expect(classifyStripeEventType("charge.dispute.created")).toBe("dispute_created");
    expect(classifyStripeEventType("charge.dispute.closed")).toBe("dispute_closed");
    expect(classifyStripeEventType("customer.subscription.updated")).toBe("subscription_updated");
    expect(classifyStripeEventType("customer.subscription.deleted")).toBe("subscription_deleted");
  });

  it("ignores everything else", () => {
    expect(classifyStripeEventType("payment_intent.created")).toBe("ignored");
  });
});
