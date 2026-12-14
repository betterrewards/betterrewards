import { assert, constantFrom, integer, property } from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CLICK_METADATA_KEY,
  currencyExponent,
  DEFAULT_PROGRAM_TERMS,
  formatMinorUnits,
  isCurrencyCode,
  normalizeCurrency,
  parseMajorUnits,
  VIA_QUERY_PARAM,
} from "../src/index";

describe("round-trip properties", () => {
  it("format then parse returns the amount for every exponent class", () => {
    assert(
      property(
        integer({ min: 0, max: 999_999_999 }),
        constantFrom("usd", "eur", "jpy", "krw", "kwd", "bhd"),
        (amount, currency) => {
          expect(parseMajorUnits(formatMinorUnits(amount, currency), currency)).toBe(amount);
        },
      ),
    );
  });

  it("parse then format normalizes to the canonical major form", () => {
    assert(
      property(integer({ min: 0, max: 999_999 }), integer({ min: 0, max: 99 }), (whole, frac) => {
        const text = `${whole}.${String(frac).padStart(2, "0")}`;
        expect(formatMinorUnits(parseMajorUnits(text, "usd")!, "usd")).toBe(text);
      }),
    );
  });

  it("exponent is case-insensitive and stable", () => {
    assert(
      property(constantFrom("usd", "jpy", "kwd", "eur"), (c) => {
        expect(currencyExponent(c.toUpperCase())).toBe(currencyExponent(c));
        expect(normalizeCurrency(` ${c.toUpperCase()} `)).toBe(c);
      }),
    );
  });
});

describe("normalizeCurrency", () => {
  it("trims and lowercases", () => {
    expect(normalizeCurrency(" USD ")).toBe("usd");
    expect(normalizeCurrency("jpy")).toBe("jpy");
    expect(normalizeCurrency("")).toBe("");
  });
});

describe("isCurrencyCode", () => {
  it("accepts exactly three lowercase letters", () => {
    expect(isCurrencyCode("usd")).toBe(true);
    expect(isCurrencyCode("jpy")).toBe(true);
    expect(isCurrencyCode("USD")).toBe(false);
    expect(isCurrencyCode("us")).toBe(false);
    expect(isCurrencyCode("usdd")).toBe(false);
    expect(isCurrencyCode("u1d")).toBe(false);
    expect(isCurrencyCode("")).toBe(false);
  });
});

describe("currencyExponent", () => {
  it.each([
    ["jpy", 0],
    ["krw", 0],
    ["clp", 0],
    ["JPY", 0],
    [" JPY ", 0],
    ["bhd", 3],
    ["kwd", 3],
    ["omr", 3],
    ["usd", 2],
    ["eur", 2],
    ["", 2],
  ])("%s has exponent %i", (currency, exponent) => {
    expect(currencyExponent(currency)).toBe(exponent);
  });
});

describe("parseMajorUnits", () => {
  it.each([
    ["12.50", "usd", 1250],
    ["12.5", "usd", 1250],
    ["12", "usd", 1200],
    ["0.05", "usd", 5],
    ["0", "usd", 0],
    ["1500", "jpy", 1500],
    ["1.234", "kwd", 1234],
    ["1.2", "kwd", 1200],
    [" 12.50 ", "usd", 1250],
  ])("parses %s %s to %i minor units", (value, currency, minor) => {
    expect(parseMajorUnits(value, currency)).toBe(minor);
  });

  it.each([
    ["12.345", "usd"],
    ["1500.0", "jpy"],
    ["1.2345", "kwd"],
    ["", "usd"],
    ["abc", "usd"],
    ["-1.00", "usd"],
    ["1,000.00", "usd"],
    ["12.", "usd"],
    [".5", "usd"],
    ["99999999999999999999", "usd"],
  ])("rejects %s %s", (value, currency) => {
    expect(parseMajorUnits(value, currency)).toBeNull();
  });
});

describe("formatMinorUnits", () => {
  it.each([
    [123456, "usd", "1234.56"],
    [1500, "jpy", "1500"],
    [-500, "usd", "-5.00"],
    [-1500, "jpy", "-1500"],
    [5, "usd", "0.05"],
    [0, "usd", "0.00"],
    [0, "jpy", "0"],
    [1234, "kwd", "1.234"],
    [5, "kwd", "0.005"],
    [1234.9, "usd", "12.34"],
    [1500, "JPY", "1500"],
  ])("formats %i %s as %s", (amount, currency, formatted) => {
    expect(formatMinorUnits(amount, currency)).toBe(formatted);
  });
});

describe("shared constants", () => {
  it("pins the new-program defaults and wire keys", () => {
    expect(DEFAULT_PROGRAM_TERMS).toEqual({
      rate: { type: "percent", bps: 3000 },
      duration: { kind: "first_payment" },
      holdDays: 30,
      attributionWindowDays: 30,
      eligibleProductIds: [],
    });
    expect(VIA_QUERY_PARAM).toBe("via");
    expect(CLICK_METADATA_KEY).toBe("betterrewards_referral");
  });
});
