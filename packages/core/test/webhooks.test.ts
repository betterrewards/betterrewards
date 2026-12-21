import { describe, expect, it } from "vitest";
import {
  isChatEventType,
  nextDeliveryDelaySeconds,
  signWebhookPayload,
  verifyWebhookSignature,
  WEBHOOK_MAX_ATTEMPTS,
} from "../src/index";

const secret = "whsec_test_betterrewards_outbound";
const body = JSON.stringify({ type: "payout.confirmed", data: { payout_id: "pay_1" } });

describe("outbound webhook signatures", () => {
  it("signs as t=<unix>,v1=<hex hmac of `${t}.${body}`> and verifies", async () => {
    const header = await signWebhookPayload({ secret, body, timestamp: 1_800_000_000 });
    expect(header).toMatch(/^t=1800000000,v1=[0-9a-f]{64}$/);
    await expect(
      verifyWebhookSignature({ secret, body, header, now: new Date(1_800_000_000 * 1000) }),
    ).resolves.toBe(true);
  });

  it("rejects a tampered body, a wrong secret and a stale timestamp", async () => {
    const header = await signWebhookPayload({ secret, body, timestamp: 1_800_000_000 });
    const at = new Date(1_800_000_000 * 1000);
    await expect(
      verifyWebhookSignature({ secret, body: `${body} `, header, now: at }),
    ).resolves.toBe(false);
    await expect(verifyWebhookSignature({ secret: "other", body, header, now: at })).resolves.toBe(
      false,
    );
    await expect(
      verifyWebhookSignature({ secret, body, header, now: new Date(at.getTime() + 301_000) }),
    ).resolves.toBe(false);
    await expect(
      verifyWebhookSignature({ secret, body, header: "garbage", now: at }),
    ).resolves.toBe(false);
  });
});

describe("chat events", () => {
  it("sends people-readable events to chat and never change notices", () => {
    expect(isChatEventType("commission.created")).toBe(true);
    expect(isChatEventType("commission.reversed")).toBe(true);
    expect(isChatEventType("partner.applied")).toBe(true);
    expect(isChatEventType("payout.confirmed")).toBe(true);
    expect(isChatEventType("instance.updated")).toBe(false);
    expect(isChatEventType("program.updated")).toBe(false);
    expect(isChatEventType("partner.updated")).toBe(false);
    expect(isChatEventType("partner.flagged")).toBe(false);
  });
});

describe("nextDeliveryDelaySeconds", () => {
  it("backs off exponentially and is capped", () => {
    expect(nextDeliveryDelaySeconds(1)).toBe(30);
    expect(nextDeliveryDelaySeconds(2)).toBe(60);
    expect(nextDeliveryDelaySeconds(5)).toBe(480);
    expect(nextDeliveryDelaySeconds(20)).toBe(6 * 60 * 60);
  });

  it("stops after the maximum number of attempts", () => {
    expect(nextDeliveryDelaySeconds(WEBHOOK_MAX_ATTEMPTS)).toBeNull();
  });
});
