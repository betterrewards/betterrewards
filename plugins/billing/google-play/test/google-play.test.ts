import { describe, expect, it } from "vitest";
import {
  classifyGooglePlaySubscriptionNotification,
  GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION,
  googlePlayMicrosToMinor,
  googlePlayPaymentKey,
  isObfuscatedAccountId,
} from "../src/index";

describe("@betterrewards/google-play", () => {
  it("validates obfuscatedAccountId length and characters", () => {
    expect(isObfuscatedAccountId("clk_0123456789abcdef0123456789abcdef")).toBe(true);
    expect(isObfuscatedAccountId("a".repeat(65))).toBe(false);
    expect(isObfuscatedAccountId("has space")).toBe(false);
    expect(isObfuscatedAccountId("")).toBe(false);
  });

  it("formats idempotency keys and converts micros to minor units", () => {
    expect(googlePlayPaymentKey("GPA.3311-2233-4455-66778..1")).toBe(
      "gplay:GPA.3311-2233-4455-66778..1",
    );
    expect(googlePlayMicrosToMinor(9_990_000)).toBe(999);
    expect(googlePlayMicrosToMinor(49_000_000)).toBe(4900);
  });

  it("classifies Google Play RTDN subscription notification codes", () => {
    expect(
      classifyGooglePlaySubscriptionNotification(GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.PURCHASED),
    ).toBe("earning");
    expect(
      classifyGooglePlaySubscriptionNotification(GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.RENEWED),
    ).toBe("earning");
    expect(
      classifyGooglePlaySubscriptionNotification(GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.REVOKED),
    ).toBe("reversal");
    expect(
      classifyGooglePlaySubscriptionNotification(GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.EXPIRED),
    ).toBe("subscription_ended");
    expect(
      classifyGooglePlaySubscriptionNotification(GOOGLE_PLAY_SUBSCRIPTION_NOTIFICATION.CANCELED),
    ).toBe("ignore");
  });
});
