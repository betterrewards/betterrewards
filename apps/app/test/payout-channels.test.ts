import { PAYEE_METHODS } from "@betterrewards/core";
import { payoutProviderSchema } from "@betterrewards/protocol";
import { describe, expect, it } from "vitest";
import {
  API_PAYOUT_PROVIDERS,
  channelForPayeeMethod,
  channelPays,
  isApiPayoutProvider,
  payeeMethodsFor,
  payoutChannel,
} from "~/lib/payout-channels";

describe("payout channels", () => {
  it("has one channel per protocol payout provider", () => {
    expect(API_PAYOUT_PROVIDERS).toEqual(payoutProviderSchema.options);
    for (const provider of API_PAYOUT_PROVIDERS) {
      expect(payoutChannel(provider).id).toBe(provider);
      expect(isApiPayoutProvider(provider)).toBe(true);
    }
    expect(isApiPayoutProvider("manual")).toBe(false);
    expect(isApiPayoutProvider(null)).toBe(false);
  });

  it("offers the payee methods the enabled channels pay", () => {
    expect(payeeMethodsFor({ paypal: false, wise: false })).toEqual(PAYEE_METHODS);
    expect(payeeMethodsFor({ paypal: true, wise: false })).toEqual(["paypal"]);
    expect(payeeMethodsFor({ paypal: false, wise: true })).toEqual([
      "bank_transfer",
      "wise",
      "alipay",
    ]);
    expect(payeeMethodsFor({ paypal: true, wise: true })).toEqual([
      "paypal",
      "bank_transfer",
      "wise",
      "alipay",
    ]);
  });

  it("routes a payee method to the channel that pays it", () => {
    expect(channelForPayeeMethod("bank_transfer", { paypal: true, wise: true })).toBe("wise");
    expect(channelForPayeeMethod("paypal", { paypal: false, wise: true })).toBe("manual");
    expect(channelPays("wise", "alipay")).toBe(true);
    expect(channelPays("paypal", "alipay")).toBe(false);
    expect(channelPays("paypal", null)).toBe(false);
  });
});
