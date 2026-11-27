import { describe, expect, it } from "vitest";
import {
  appleMilliunitsToMinor,
  applePaymentKey,
  classifyAppleNotification,
  isAppAccountToken,
} from "../src/index";

describe("@betterrewards/apple-iap", () => {
  it("validates StoreKit 2 appAccountToken UUIDs", () => {
    expect(isAppAccountToken("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(isAppAccountToken("clk_0123456789abcdef0123456789abcdef")).toBe(false);
  });

  it("formats idempotency keys and converts Apple milliunits to minor units", () => {
    expect(applePaymentKey("2000000123456789")).toBe("apple:2000000123456789");
    expect(appleMilliunitsToMinor(9990)).toBe(999);
    expect(appleMilliunitsToMinor(19990)).toBe(1999);
  });

  it("classifies App Store Server Notification V2 types", () => {
    expect(classifyAppleNotification("SUBSCRIBED")).toBe("earning");
    expect(classifyAppleNotification("DID_RENEW")).toBe("earning");
    expect(classifyAppleNotification("REFUND")).toBe("reversal");
    expect(classifyAppleNotification("REVOKE")).toBe("reversal");
    expect(classifyAppleNotification("EXPIRED")).toBe("subscription_ended");
    expect(classifyAppleNotification("TEST")).toBe("ignore");
  });
});
