import { describe, expect, it } from "vitest";
import {
  classifyRevenueCatEvent,
  extractRevenueCatClickId,
  revenueCatAttributes,
  revenueCatPaymentKey,
} from "../src/index";

const CLK = "clk_0123456789abcdef0123456789abcdef";

describe("@betterrewards/revenuecat", () => {
  it("formats subscriber attributes and extracts click ids from webhook payloads", () => {
    expect(revenueCatAttributes(CLK)).toEqual({ br_click_id: CLK });
    expect(revenueCatAttributes(null)).toEqual({});
    expect(extractRevenueCatClickId({ br_click_id: { value: CLK } })).toBe(CLK);
    expect(extractRevenueCatClickId({ br_click_id: { value: "invalid" } })).toBeNull();
  });

  it("formats idempotency keys and classifies RevenueCat webhook events", () => {
    expect(revenueCatPaymentKey("2000000999")).toBe("rc:2000000999");
    expect(classifyRevenueCatEvent("INITIAL_PURCHASE")).toBe("earning");
    expect(classifyRevenueCatEvent("RENEWAL")).toBe("earning");
    expect(classifyRevenueCatEvent("CANCELLATION", "CUSTOMER_SUPPORT")).toBe("reversal");
    expect(classifyRevenueCatEvent("CANCELLATION", "UNSUBSCRIBE")).toBe("ignore");
    expect(classifyRevenueCatEvent("EXPIRATION")).toBe("subscription_ended");
  });
});
