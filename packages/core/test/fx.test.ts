import { describe, expect, it } from "vitest";
import { convertMinorUnits, totalInCurrency } from "../src/index";

// ECB-style rates: units per euro.
const rates = new Map([
  ["usd", 1.08],
  ["aud", 1.65],
  ["jpy", 162.5],
  ["kwd", 0.333],
]);

describe("convertMinorUnits", () => {
  it("leaves an amount in its own currency alone", () => {
    expect(convertMinorUnits(1_234, "usd", "USD", rates)).toBe(1_234);
  });

  it("converts through the euro, between currencies with different minor units", () => {
    // A$16.50 = €10.00 = $10.80
    expect(convertMinorUnits(1_650, "aud", "usd", rates)).toBe(1_080);
    // ¥16,250 = €100.00
    expect(convertMinorUnits(16_250, "jpy", "eur", rates)).toBe(10_000);
    // €100.00 = ¥16,250 (no minor unit)
    expect(convertMinorUnits(10_000, "eur", "jpy", rates)).toBe(16_250);
    // €10.00 = 3.330 KWD (three-decimal)
    expect(convertMinorUnits(1_000, "eur", "kwd", rates)).toBe(3_330);
  });

  it("returns null for a currency without a rate", () => {
    expect(convertMinorUnits(100, "twd", "usd", rates)).toBeNull();
    expect(convertMinorUnits(100, "usd", "twd", rates)).toBeNull();
  });
});

describe("totalInCurrency", () => {
  it("adds what it can convert and lists the rest by currency", () => {
    expect(
      totalInCurrency(
        [
          { currency: "usd", amount: 1_080 },
          { currency: "aud", amount: 1_650 },
          { currency: "twd", amount: 5_000 },
          { currency: "TWD", amount: 1_000 },
        ],
        "aud",
        rates,
      ),
    ).toEqual({
      currency: "aud",
      amount: 3_300,
      unconverted: [{ currency: "twd", amount: 6_000 }],
    });
  });
});
