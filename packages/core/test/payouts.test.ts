import { describe, expect, it } from "vitest";
import {
  availablePayeeMethods,
  buildPayoutBatch,
  formatMinorUnits,
  isPayoutDay,
  isSelfReferral,
  expectedPayoutDate,
  nextPayoutDate,
  parseMajorUnits,
  PAYEE_METHODS,
  paypalPayoutsCsv,
  paypalRecipient,
  payoutsToCsv,
  providerForPayeeMethod,
} from "../src/index";

describe("buildPayoutBatch", () => {
  const entries = [
    { id: "e1", partnerId: "ptr_a", currency: "usd", amount: 6_000 },
    { id: "e2", partnerId: "ptr_a", currency: "usd", amount: 5_000 },
    { id: "e3", partnerId: "ptr_a", currency: "usd", amount: -1_000 },
    { id: "e4", partnerId: "ptr_a", currency: "eur", amount: 3_000 },
    { id: "e5", partnerId: "ptr_b", currency: "usd", amount: 2_000 },
  ];

  it("groups approved entries per partner and currency and nets reversals", () => {
    const batch = buildPayoutBatch({ entries, minimumByCurrency: {} });
    expect(batch.payouts).toEqual([
      { partnerId: "ptr_a", currency: "eur", amount: 3_000, entryIds: ["e4"] },
      { partnerId: "ptr_a", currency: "usd", amount: 10_000, entryIds: ["e1", "e2", "e3"] },
      { partnerId: "ptr_b", currency: "usd", amount: 2_000, entryIds: ["e5"] },
    ]);
    expect(batch.carriedOver).toEqual([]);
  });

  it("carries balances below the per-currency minimum over to the next batch", () => {
    const batch = buildPayoutBatch({ entries, minimumByCurrency: { usd: 5_000 } });
    expect(batch.payouts.map((p) => `${p.partnerId}:${p.currency}`)).toEqual([
      "ptr_a:eur",
      "ptr_a:usd",
    ]);
    expect(batch.carriedOver).toEqual([
      { partnerId: "ptr_b", currency: "usd", amount: 2_000, reason: "below_minimum" },
    ]);
  });

  it("never pays a non-positive net balance", () => {
    const batch = buildPayoutBatch({
      entries: [
        { id: "x1", partnerId: "ptr_c", currency: "usd", amount: 1_000 },
        { id: "x2", partnerId: "ptr_c", currency: "usd", amount: -1_000 },
      ],
      minimumByCurrency: {},
    });
    expect(batch.payouts).toEqual([]);
    expect(batch.carriedOver).toEqual([
      { partnerId: "ptr_c", currency: "usd", amount: 0, reason: "non_positive" },
    ]);
  });
});

describe("formatMinorUnits", () => {
  it("formats two-decimal and zero-decimal currencies", () => {
    expect(formatMinorUnits(123_456, "usd")).toBe("1234.56");
    expect(formatMinorUnits(5, "EUR")).toBe("0.05");
    expect(formatMinorUnits(1_500, "jpy")).toBe("1500");
    expect(formatMinorUnits(-250, "usd")).toBe("-2.50");
  });
});

describe("payoutsToCsv", () => {
  it("writes a header and one row per payout with decimal amounts", () => {
    const csv = payoutsToCsv([
      {
        payoutId: "pay_1",
        partnerId: "ptr_a",
        partnerExternalId: "ext-42",
        partnerName: "Ada, Inc.",
        partnerEmail: "ada@example.com",
        currency: "usd",
        amount: 10_000,
        programName: "Pro",
        payoutMethod: "paypal",
        payoutDetails: "ada@example.com",
      },
    ]);
    expect(csv).toBe(
      [
        "payout_id,partner_id,partner_external_id,partner_name,partner_email,currency,amount,amount_minor,program,payout_method,payout_details,legal_name,tax_id",
        'pay_1,ptr_a,ext-42,"Ada, Inc.",ada@example.com,USD,100.00,10000,Pro,paypal,ada@example.com,,',
        "",
      ].join("\r\n"),
    );
  });

  it("neutralizes spreadsheet formulas and escapes quotes", () => {
    const csv = payoutsToCsv([
      {
        payoutId: "pay_2",
        partnerId: "ptr_b",
        partnerExternalId: null,
        partnerName: '=HYPERLINK("http://evil")',
        partnerEmail: "+cmd@example.com",
        currency: "eur",
        amount: 1,
      },
    ]);
    const row = csv.split("\r\n")[1];
    expect(row).toBe(
      `pay_2,ptr_b,,"'=HYPERLINK(""http://evil"")",'+cmd@example.com,EUR,0.01,1,,,,,`,
    );
  });
});

const day = (value: string) => new Date(`${value}T12:00:00Z`);

describe("nextPayoutDate", () => {
  it("uses this month until the day has passed, then the next", () => {
    expect(nextPayoutDate(15, day("2026-11-10")).toISOString().slice(0, 10)).toBe("2026-11-15");
    expect(nextPayoutDate(15, day("2026-11-15")).toISOString().slice(0, 10)).toBe("2026-11-15");
    expect(nextPayoutDate(15, day("2026-11-16")).toISOString().slice(0, 10)).toBe("2026-12-15");
    expect(nextPayoutDate(1, day("2026-12-31")).toISOString().slice(0, 10)).toBe("2027-01-01");
  });
  it("knows when a batch is due", () => {
    expect(isPayoutDay(15, day("2026-11-15"))).toBe(true);
    expect(isPayoutDay(15, day("2026-11-14"))).toBe(false);
    expect(isPayoutDay(null, day("2026-11-15"))).toBe(false);
  });
});

describe("parseMajorUnits", () => {
  it("converts typed amounts by the currency's decimals", () => {
    expect(parseMajorUnits("12.50", "usd")).toBe(1250);
    expect(parseMajorUnits("50", "usd")).toBe(5000);
    expect(parseMajorUnits("500", "jpy")).toBe(500);
    expect(parseMajorUnits("1.5", "jpy")).toBeNull();
    expect(parseMajorUnits("1.234", "usd")).toBeNull();
    expect(parseMajorUnits("-1", "usd")).toBeNull();
    expect(parseMajorUnits("abc", "usd")).toBeNull();
  });
});

describe("isSelfReferral", () => {
  it("matches the partner's address despite case, tags and Gmail dots", () => {
    expect(isSelfReferral("Pat+shop@Example.net", ["pat@example.net"])).toBe(true);
    expect(isSelfReferral("p.a.t@gmail.com", ["pat@googlemail.com"])).toBe(true);
    expect(isSelfReferral("p.a.t@example.net", ["pat@example.net"])).toBe(false);
    expect(isSelfReferral("someone@example.net", ["pat@example.net"])).toBe(false);
    expect(isSelfReferral(null, ["pat@example.net"])).toBe(false);
  });
});

const utcDay = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe("expectedPayoutDate", () => {
  it("is the first payout day after the day a commission clears", () => {
    // Clears Dec 24 -> the Dec 1 batch has passed -> Jan 1.
    expect(expectedPayoutDate(1, new Date("2026-12-24T03:00:00Z"))).toEqual(utcDay("2027-01-01"));
    // Clears Nov 30 -> Dec 1.
    expect(expectedPayoutDate(1, new Date("2026-11-30T10:00:00Z"))).toEqual(utcDay("2026-12-01"));
    // Clears on the payout day itself -> the following month, to be safe.
    expect(expectedPayoutDate(15, new Date("2026-12-15T00:30:00Z"))).toEqual(utcDay("2027-01-15"));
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

describe("availablePayeeMethods & providerForPayeeMethod", () => {
  const paypal = { id: "paypal", payeeMethods: ["paypal"] } as const;
  const wise = { id: "wise", payeeMethods: ["bank_transfer", "wise", "alipay"] } as const;

  it("shows only bank_transfer, wise email, and alipay when only Wise is connected", () => {
    expect(availablePayeeMethods([wise])).toEqual(["bank_transfer", "wise", "alipay"]);
  });

  it("shows only paypal when only PayPal is connected", () => {
    expect(availablePayeeMethods([paypal])).toEqual(["paypal"]);
  });

  it("shows paypal, bank_transfer, wise, and alipay when both are connected", () => {
    expect(availablePayeeMethods([paypal, wise])).toEqual([
      "paypal",
      "bank_transfer",
      "wise",
      "alipay",
    ]);
  });

  it("lists a method two channels share once, under the first", () => {
    const other = { id: "other", payeeMethods: ["wise", "other"] } as const;
    expect(availablePayeeMethods([wise, other])).toEqual([
      "bank_transfer",
      "wise",
      "alipay",
      "other",
    ]);
    expect(providerForPayeeMethod("wise", [wise, other])).toBe("wise");
  });

  it("keeps all manual methods available when no API channel is enabled", () => {
    expect(availablePayeeMethods([])).toEqual(PAYEE_METHODS);
  });

  it("routes each partner method to the matching enabled provider or manual fallback", () => {
    expect(providerForPayeeMethod("paypal", [paypal])).toBe("paypal");
    expect(providerForPayeeMethod("paypal", [wise])).toBe("manual");
    expect(providerForPayeeMethod("bank_transfer", [wise])).toBe("wise");
    expect(providerForPayeeMethod("wise", [wise])).toBe("wise");
    expect(providerForPayeeMethod("alipay", [wise])).toBe("wise");
    expect(providerForPayeeMethod("alipay", [paypal])).toBe("manual");
    expect(providerForPayeeMethod("other", [paypal, wise])).toBe("manual");
    expect(providerForPayeeMethod(null, [paypal, wise])).toBe("manual");
  });
});
