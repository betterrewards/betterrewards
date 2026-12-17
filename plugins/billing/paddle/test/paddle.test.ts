import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  classifyPaddleAdjustment,
  classifyPaddleEvent,
  PADDLE_PROVIDER,
  PADDLE_REQUIRED_EVENTS,
  PADDLE_SIGNATURE_TOLERANCE_SECONDS,
  paddleAmountToMinor,
  paddleClickId,
  paddleCustomerKey,
  paddlePaymentKey,
  PaddleSignatureError,
  readClickId,
  referralMetadata,
  verifyPaddleSignature,
  withReferral,
} from "../src/index";

const CLK = "clk_0123456789abcdef0123456789abcdef";
const OTHER_CLK = "clk_fedcba9876543210fedcba9876543210";
const SECRET = "pdl_ntfset_01gkpjp8bkm3tm53kdgkx6sms7_testsecret";
const NOW = new Date("2026-06-10T08:00:00.000Z");
const TS = Math.floor(NOW.getTime() / 1000);
const BODY = '{"event_id":"evt_01hv8x2axb33yr5y238zfwcn5p","event_type":"transaction.completed"}';

function signature(timestamp: number, body = BODY, secret = SECRET): string {
  return createHmac("sha256", secret).update(`${timestamp}:${body}`).digest("hex");
}

const headers = (value?: string) =>
  new Headers(value === undefined ? {} : { "Paddle-Signature": value });

describe("@betterrewards/paddle webhook signatures", () => {
  it("verifies a valid Paddle-Signature header", async () => {
    const h1 = signature(TS);
    await expect(
      verifyPaddleSignature({
        headers: headers(`ts=${TS};h1=${h1}`),
        body: BODY,
        secret: SECRET,
        now: NOW,
      }),
    ).resolves.toEqual({ timestamp: TS });
  });

  it("accepts any matching h1 during secret rotation and uppercase hex", async () => {
    const h1 = signature(TS).toUpperCase();
    await expect(
      verifyPaddleSignature({
        headers: headers(`ts=${TS};h1=${"0".repeat(64)};h1=${h1}`),
        body: BODY,
        secret: SECRET,
        now: NOW,
      }),
    ).resolves.toEqual({ timestamp: TS });
  });

  it("rejects a missing header, wrong secret and tampered body", async () => {
    await expect(
      verifyPaddleSignature({ headers: headers(), body: BODY, secret: SECRET, now: NOW }),
    ).rejects.toMatchObject({ code: "missing_header" });
    const h1 = signature(TS);
    await expect(
      verifyPaddleSignature({
        headers: headers(`ts=${TS};h1=${h1}`),
        body: BODY,
        secret: "another-secret",
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "invalid_signature" });
    await expect(
      verifyPaddleSignature({
        headers: headers(`ts=${TS};h1=${h1}`),
        body: `${BODY} `,
        secret: SECRET,
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "invalid_signature" });
  });

  it("rejects malformed headers", async () => {
    for (const header of [
      `h1=${signature(TS)}`,
      `ts=${TS}`,
      `ts=${TS};h1=nothex`,
      `ts=${TS};h1=${"0".repeat(64)};ts=${TS}`,
      `ts=abc;h1=${signature(TS)}`,
      `ts=${TS};h1=${signature(TS)};`,
      `ts=${TS};x=1;h1=${signature(TS)}`,
    ]) {
      await expect(
        verifyPaddleSignature({ headers: headers(header), body: BODY, secret: SECRET, now: NOW }),
      ).rejects.toBeInstanceOf(PaddleSignatureError);
    }
  });

  it("rejects stale and future timestamps outside the tolerance", async () => {
    const tolerance = PADDLE_SIGNATURE_TOLERANCE_SECONDS;
    const stale = TS - tolerance - 1;
    await expect(
      verifyPaddleSignature({
        headers: headers(`ts=${stale};h1=${signature(stale)}`),
        body: BODY,
        secret: SECRET,
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "stale_timestamp" });
    const future = TS + tolerance + 1;
    await expect(
      verifyPaddleSignature({
        headers: headers(`ts=${future};h1=${signature(future)}`),
        body: BODY,
        secret: SECRET,
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "stale_timestamp" });
    const edge = TS - tolerance;
    await expect(
      verifyPaddleSignature({
        headers: headers(`ts=${edge};h1=${signature(edge)}`),
        body: BODY,
        secret: SECRET,
        now: NOW,
      }),
    ).resolves.toEqual({ timestamp: edge });
  });

  it("rejects an empty secret", async () => {
    await expect(
      verifyPaddleSignature({
        headers: headers(`ts=${TS};h1=${signature(TS)}`),
        body: BODY,
        secret: "",
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "invalid_signature" });
  });
});

describe("@betterrewards/paddle classification and helpers", () => {
  it("names its provider and required events", () => {
    expect(PADDLE_PROVIDER).toBe("paddle");
    expect(PADDLE_REQUIRED_EVENTS).toEqual([
      "transaction.completed",
      "adjustment.created",
      "adjustment.updated",
      "subscription.updated",
      "subscription.canceled",
    ]);
  });

  it("classifies handled and ignored event types", () => {
    expect(classifyPaddleEvent("transaction.completed")).toBe("transaction_completed");
    expect(classifyPaddleEvent("adjustment.created")).toBe("adjustment");
    expect(classifyPaddleEvent("adjustment.updated")).toBe("adjustment");
    expect(classifyPaddleEvent("subscription.updated")).toBe("subscription_updated");
    expect(classifyPaddleEvent("subscription.canceled")).toBe("subscription_canceled");
    expect(classifyPaddleEvent("transaction.paid")).toBe("ignored");
    expect(classifyPaddleEvent("customer.created")).toBe("ignored");
  });

  it("classifies adjustments by action and status", () => {
    expect(classifyPaddleAdjustment({ action: "refund", status: "approved" })).toBe("refund");
    expect(classifyPaddleAdjustment({ action: "refund", status: "pending_approval" })).toBe(
      "ignored",
    );
    expect(classifyPaddleAdjustment({ action: "refund", status: "rejected" })).toBe(
      "refund_reversed",
    );
    expect(classifyPaddleAdjustment({ action: "refund", status: "reversed" })).toBe(
      "refund_reversed",
    );
    expect(classifyPaddleAdjustment({ action: "chargeback", status: "approved" })).toBe("dispute");
    expect(classifyPaddleAdjustment({ action: "chargeback_reverse", status: "approved" })).toBe(
      "dispute_won",
    );
    expect(classifyPaddleAdjustment({ action: "credit", status: "approved" })).toBe("ignored");
    expect(classifyPaddleAdjustment({ action: "chargeback_warning", status: "approved" })).toBe(
      "ignored",
    );
    expect(classifyPaddleAdjustment({ action: "credit_reverse", status: "approved" })).toBe(
      "ignored",
    );
  });

  it("builds prefixed keys and parses minor-unit strings", () => {
    expect(paddleCustomerKey("ctm_123")).toBe("paddle:ctm_123");
    expect(paddlePaymentKey("txn_456")).toBe("paddle:txn_456");
    expect(paddleAmountToMinor("1000")).toBe(1000);
    expect(paddleAmountToMinor("0")).toBe(0);
    expect(paddleAmountToMinor("-500")).toBe(-500);
    expect(paddleAmountToMinor(2500)).toBe(2500);
    expect(paddleAmountToMinor("10.50")).toBeNull();
    expect(paddleAmountToMinor("abc")).toBeNull();
    expect(paddleAmountToMinor(null)).toBeNull();
    expect(paddleAmountToMinor(1.5)).toBeNull();
  });

  it("reads click ids from custom_data, cookies and shapes referral checkout params", () => {
    expect(paddleClickId({ betterrewards_referral: CLK })).toBe(CLK);
    expect(paddleClickId({ betterrewards_referral: "nope" })).toBeNull();
    expect(paddleClickId(null)).toBeNull();
    expect(paddleClickId([CLK])).toBeNull();
    expect(readClickId(`foo=1; betterrewards_referral=${CLK}`)).toBe(CLK);
    expect(readClickId("foo=1")).toBeNull();
    expect(referralMetadata(CLK)).toEqual({ betterrewards_referral: CLK });
    expect(referralMetadata("not-a-click")).toEqual({});
    expect(referralMetadata(null)).toEqual({});
    expect(withReferral({ custom_data: { existing: "x" }, other: 1 }, CLK)).toEqual({
      custom_data: { existing: "x", betterrewards_referral: CLK },
      other: 1,
    });
    const untouched = { custom_data: { existing: "x" } };
    expect(withReferral(untouched, OTHER_CLK)).toEqual({
      custom_data: { existing: "x", betterrewards_referral: OTHER_CLK },
    });
    expect(withReferral(untouched, null)).toBe(untouched);
  });
});
