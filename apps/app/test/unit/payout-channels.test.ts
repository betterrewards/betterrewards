import { PAYEE_METHODS } from "@betterrewards/core";
import { payoutProviderSchema } from "../../src/lib/provider-ids";
import { describe, expect, it } from "vitest";
import {
  API_PAYOUT_PROVIDERS,
  channelForPayeeMethod,
  channelPays,
  isApiPayoutProvider,
  payeeMethodsFor,
  payoutChannel,
} from "~/lib/payout-channels";
import { paypalPayoutsCsv, paypalRecipient } from "~/server/payout-providers/providers/paypal/csv";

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

describe("paypalPayoutsCsv", () => {
  const row = {
    payoutId: "pay_0123456789abcdef0123456789abcdef",
    payoutDetails: "PayPal: Ada@Example.com",
    currency: "usd",
    amount: 12_345,
    note: "Acme partner commissions (Pro)",
  };

  it("finds the PayPal email or payer id in what the partner typed", () => {
    expect(paypalRecipient(" ada@example.com ")).toBe("ada@example.com");
    expect(paypalRecipient("PayPal: Ada@Example.com")).toBe("ada@example.com");
    expect(paypalRecipient("ABCDEFGH12345")).toBe("ABCDEFGH12345");
    expect(paypalRecipient("my paypal")).toBeNull();
  });

  it("writes PayPal's upload format: no header, one currency, 30-character ids", () => {
    const { csv, skipped } = paypalPayoutsCsv("usd", [
      row,
      { ...row, payoutId: "pay_eur", currency: "eur" },
      { ...row, payoutId: "pay_none", payoutDetails: "ask me" },
    ]);
    expect(csv).toBe(
      "ada@example.com,123.45,USD,0123456789abcdef0123456789abcd,Acme partner commissions (Pro),PAYPAL\r\n",
    );
    expect(skipped).toEqual(["pay_eur", "pay_none"]);
  });

  it("uses a decimal comma for EUR, no decimals for JPY, and neutralizes formulas", () => {
    expect(paypalPayoutsCsv("eur", [{ ...row, currency: "eur" }]).csv).toContain(',"123,45",EUR,');
    expect(paypalPayoutsCsv("jpy", [{ ...row, currency: "jpy", amount: 5000 }]).csv).toContain(
      ",5000,JPY,",
    );
    expect(paypalPayoutsCsv("usd", [{ ...row, note: "=HYPERLINK(1)" }]).csv).toContain(
      ",'=HYPERLINK(1),",
    );
  });
});
