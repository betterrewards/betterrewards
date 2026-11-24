// Stripe's zero- and three-decimal currencies; everything else uses two decimals.
// https://docs.stripe.com/currencies#zero-decimal
const ZERO_DECIMAL = new Set([
  "bif",
  "clp",
  "djf",
  "gnf",
  "jpy",
  "kmf",
  "krw",
  "mga",
  "pyg",
  "rwf",
  "ugx",
  "vnd",
  "vuv",
  "xaf",
  "xof",
  "xpf",
]);
const THREE_DECIMAL = new Set(["bhd", "jod", "kwd", "omr", "tnd"]);

/** Lowercase ISO 4217, the form Stripe uses in API objects. */
export function normalizeCurrency(currency: string): string {
  return currency.trim().toLowerCase();
}

export function isCurrencyCode(currency: string): boolean {
  return /^[a-z]{3}$/.test(currency);
}

export function currencyExponent(currency: string): number {
  const code = normalizeCurrency(currency);
  if (ZERO_DECIMAL.has(code)) return 0;
  if (THREE_DECIMAL.has(code)) return 3;
  return 2;
}

/** 123456 usd -> "1234.56"; 1500 jpy -> "1500". Plain decimal, no grouping or symbol. */
/** Parses an amount typed in major units ("12.50") into minor units; null if it is not one. */
export function parseMajorUnits(value: string, currency: string): number | null {
  const exponent = currencyExponent(currency);
  const match = value.trim().match(/^(\d+)(?:\.(\d+))?$/);
  if (!match) return null;
  const whole = match[1] ?? "0";
  const fraction = match[2] ?? "";
  if (fraction.length > exponent) return null;
  const minor = Number(`${whole}${fraction.padEnd(exponent, "0")}`);
  return Number.isSafeInteger(minor) ? minor : null;
}

export function formatMinorUnits(amount: number, currency: string): string {
  const exponent = currencyExponent(currency);
  const sign = amount < 0 ? "-" : "";
  const digits = Math.abs(Math.trunc(amount)).toString();
  if (exponent === 0) return `${sign}${digits}`;
  const padded = digits.padStart(exponent + 1, "0");
  return `${sign}${padded.slice(0, -exponent)}.${padded.slice(-exponent)}`;
}

/** Settlement conversion details from a Stripe Charge + its BalanceTransaction. */
export type PaymentSettlement = {
  /** Original charge amount in the payment currency's minor units (e.g. 15000 for ¥15,000 JPY). */
  chargeAmount: number;
  /** Original charge currency (lowercase ISO 4217). */
  chargeCurrency: string;
  /** Gross settled amount in the account's settlement minor units (before Stripe processing fees). */
  settledAmount: number;
  /** Stripe account settlement currency (lowercase ISO 4217, e.g. "usd"). */
  settledCurrency: string;
  /** Optional Stripe major-to-major FX rate, used as fallback when chargeAmount is 0. */
  exchangeRate?: number | null;
};

/**
 * Converts a minor-unit amount from a payment's currency into Stripe's settlement currency.
 * Using `settledAmount / chargeAmount` naturally accounts for both the FX rate and any
 * decimal-precision difference (e.g. 0-decimal JPY -> 2-decimal USD).
 */
export function convertToSettlementCurrency(
  amountMinor: number,
  settlement: PaymentSettlement,
): number {
  const from = normalizeCurrency(settlement.chargeCurrency);
  const to = normalizeCurrency(settlement.settledCurrency);
  if (from === to) return amountMinor;
  if (settlement.chargeAmount > 0 && settlement.settledAmount > 0) {
    return Math.round((amountMinor * settlement.settledAmount) / settlement.chargeAmount);
  }
  if (settlement.exchangeRate != null && settlement.exchangeRate > 0) {
    const scale = 10 ** (currencyExponent(to) - currencyExponent(from));
    return Math.round(amountMinor * settlement.exchangeRate * scale);
  }
  return amountMinor;
}
