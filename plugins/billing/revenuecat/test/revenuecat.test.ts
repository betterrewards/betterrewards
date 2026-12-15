import { describe, expect, it } from "vitest";
import {
  classifyRevenueCatEvent,
  extractRevenueCatClickId,
  extractRevenueCatReferral,
  extractRevenueCatCustomerEmail,
  isRevenueCatSandboxEvent,
  parseRevenueCatWebhook,
  revenueCatAmountToMinor,
  revenueCatCandidateCustomerKeys,
  revenueCatCustomerKey,
  revenueCatPaymentKey,
  RevenueCatWebhookError,
  verifyRevenueCatAuthHeader,
} from "../src/index";

const CLK = "clk_0123456789abcdef0123456789abcdef";

describe("@betterrewards/revenuecat", () => {
  it("verifies Authorization header in both Bearer and raw forms", () => {
    const reqBearer = new Request("https://rewards.example.com/api/webhooks/billing/revenuecat", {
      headers: { authorization: "Bearer rc_secret_123" },
    });
    const reqRaw = new Request("https://rewards.example.com/api/webhooks/billing/revenuecat", {
      headers: { authorization: "rc_secret_123" },
    });
    const reqBad = new Request("https://rewards.example.com/api/webhooks/billing/revenuecat", {
      headers: { authorization: "Bearer wrong_secret" },
    });
    const reqEmpty = new Request("https://rewards.example.com/api/webhooks/billing/revenuecat");

    expect(verifyRevenueCatAuthHeader(reqBearer, "rc_secret_123")).toBe(true);
    expect(verifyRevenueCatAuthHeader(reqRaw, "rc_secret_123")).toBe(true);
    expect(verifyRevenueCatAuthHeader(reqBad, "rc_secret_123")).toBe(false);
    expect(verifyRevenueCatAuthHeader(reqEmpty, "rc_secret_123")).toBe(false);
  });

  it("parses Test Store INITIAL_PURCHASE webhook with subscriber attributes", () => {
    const parsed = parseRevenueCatWebhook(
      JSON.stringify({
        api_version: "1.0",
        event: {
          id: "evt_rc_1",
          type: "INITIAL_PURCHASE",
          app_user_id: "user_42",
          original_app_user_id: "$RCAnonymousID:abc",
          aliases: ["user_42", "$RCAnonymousID:abc"],
          product_id: "pro_monthly",
          environment: "SANDBOX",
          store: "APP_STORE",
          currency: "USD",
          price: 9.99,
          price_in_purchased_currency: 9.99,
          transaction_id: "txn_1001",
          original_transaction_id: "orig_1001",
          purchased_at_ms: 1_700_000_000_000,
          subscriber_attributes: {
            betterrewards_referral: { value: CLK, updated_at_ms: 1_700_000_000_000 },
            $email: { value: "buyer@example.com", updated_at_ms: 1_700_000_000_000 },
          },
        },
      }),
    );

    expect(parsed.event.type).toBe("INITIAL_PURCHASE");
    expect(classifyRevenueCatEvent(parsed.event)).toBe("earning");
    expect(isRevenueCatSandboxEvent(parsed.event)).toBe(true);
    expect(extractRevenueCatClickId(parsed.event)).toBe(CLK);
    expect(extractRevenueCatCustomerEmail(parsed.event)).toBe("buyer@example.com");
    expect(revenueCatCustomerKey(parsed.event)).toBe("rc:orig_1001");
    expect(revenueCatCandidateCustomerKeys(parsed.event)).toEqual([
      "rc:orig_1001",
      "apple:orig_1001",
      "rc_user:$RCAnonymousID:abc",
      "rc_user:user_42",
    ]);
    expect(revenueCatPaymentKey(parsed.event)).toBe("rc:txn_1001");
  });

  it("distinguishes refund CANCELLATION (CUSTOMER_SUPPORT / negative price) from normal UNSUBSCRIBE", () => {
    const refund = parseRevenueCatWebhook(
      JSON.stringify({
        api_version: "1.0",
        event: {
          id: "evt_refund",
          type: "CANCELLATION",
          cancel_reason: "CUSTOMER_SUPPORT",
          price_in_purchased_currency: -9.99,
          currency: "USD",
          transaction_id: "txn_1001",
        },
      }),
    );
    const unsub = parseRevenueCatWebhook(
      JSON.stringify({
        api_version: "1.0",
        event: {
          id: "evt_unsub",
          type: "CANCELLATION",
          cancel_reason: "UNSUBSCRIBE",
          price_in_purchased_currency: 0,
        },
      }),
    );
    const expired = parseRevenueCatWebhook(
      JSON.stringify({
        api_version: "1.0",
        event: { id: "evt_exp", type: "EXPIRATION" },
      }),
    );
    const testEvent = parseRevenueCatWebhook(
      JSON.stringify({
        api_version: "1.0",
        event: { id: "evt_test", type: "TEST" },
      }),
    );

    const refundReversed = parseRevenueCatWebhook(
      JSON.stringify({
        api_version: "1.0",
        event: { id: "evt_rev_rev", type: "REFUND_REVERSED", transaction_id: "txn_1001" },
      }),
    );

    expect(classifyRevenueCatEvent(refund.event)).toBe("reversal");
    expect(classifyRevenueCatEvent(refundReversed.event)).toBe("refund_reversed");
    expect(classifyRevenueCatEvent(unsub.event)).toBe("ignore");
    expect(classifyRevenueCatEvent(expired.event)).toBe("subscription_ended");
    expect(classifyRevenueCatEvent(testEvent.event)).toBe("test");
  });

  it("reads when the referral attribute was set, when RevenueCat says", () => {
    const base = { id: "evt_1", type: "INITIAL_PURCHASE" };
    expect(
      extractRevenueCatReferral({
        ...base,
        subscriber_attributes: {
          betterrewards_referral: { value: ` ${CLK} `, updated_at_ms: 1_800_000_000_000 },
        },
      }),
    ).toEqual({ clickId: CLK, updatedAt: new Date(1_800_000_000_000) });
    expect(
      extractRevenueCatReferral({
        ...base,
        subscriber_attributes: { betterrewards_referral: { value: CLK } },
      }),
    ).toEqual({ clickId: CLK, updatedAt: null });
    expect(
      extractRevenueCatReferral({
        ...base,
        subscriber_attributes: { betterrewards_referral: { value: "not-a-click" } },
      }),
    ).toBeNull();
  });

  it("converts decimal currency amounts to ISO minor units accurately", () => {
    expect(revenueCatAmountToMinor(9.99, "usd")).toBe(999);
    expect(revenueCatAmountToMinor(19.95, "eur")).toBe(1995);
    expect(revenueCatAmountToMinor(1500, "jpy")).toBe(1500);
    expect(revenueCatAmountToMinor(2.5, "kwd")).toBe(2500);
    expect(revenueCatAmountToMinor(-9.99, "usd")).toBe(999);
  });

  it("rejects malformed JSON or missing event fields", () => {
    expect(() => parseRevenueCatWebhook("not-json")).toThrow(RevenueCatWebhookError);
    expect(() => parseRevenueCatWebhook(JSON.stringify({ api_version: "1.0" }))).toThrow(
      RevenueCatWebhookError,
    );
  });
});
