import { currencyExponent, normalizeCurrency } from "./currency";

// Display conversion only: commissions, refunds and payouts stay in the currency they were paid
// in. Reports and totals are shown in the owner's display currency, converted at reference rates.

/** Display currencies: those the European Central Bank publishes reference rates for, and the euro. */
export const DISPLAY_CURRENCIES = [
  "aud",
  "bgn",
  "brl",
  "cad",
  "chf",
  "cny",
  "czk",
  "dkk",
  "eur",
  "gbp",
  "hkd",
  "huf",
  "idr",
  "ils",
  "inr",
  "isk",
  "jpy",
  "krw",
  "mxn",
  "myr",
  "nok",
  "nzd",
  "php",
  "pln",
  "ron",
  "sek",
  "sgd",
  "thb",
  "try",
  "usd",
  "zar",
] as const;

/** Units of each lowercase currency per one euro (the European Central Bank's reference rates). */
export type ExchangeRates = ReadonlyMap<string, number>;

/** An amount in minor units converted to another currency's minor units; null without a rate. */
export function convertMinorUnits(
  amount: number,
  from: string,
  to: string,
  rates: ExchangeRates,
): number | null {
  const source = normalizeCurrency(from);
  const target = normalizeCurrency(to);
  if (source === target) return amount;
  const perEur = (code: string) => (code === "eur" ? 1 : rates.get(code));
  const sourceRate = perEur(source);
  const targetRate = perEur(target);
  if (!sourceRate || !targetRate) return null;
  const major = amount / 10 ** currencyExponent(source);
  return Math.round((major / sourceRate) * targetRate * 10 ** currencyExponent(target));
}

export type CurrencyAmount = { currency: string; amount: number };

/** Amounts in several currencies totalled in one; those without a rate are left out, by currency (sorted). */
export type DisplayTotal = { currency: string; amount: number; unconverted: CurrencyAmount[] };

export function totalInCurrency(
  amounts: readonly CurrencyAmount[],
  to: string,
  rates: ExchangeRates,
): DisplayTotal {
  const currency = normalizeCurrency(to);
  let amount = 0;
  const unconverted = new Map<string, number>();
  for (const item of amounts) {
    const converted = convertMinorUnits(item.amount, item.currency, currency, rates);
    if (converted === null) {
      const code = normalizeCurrency(item.currency);
      unconverted.set(code, (unconverted.get(code) ?? 0) + item.amount);
    } else {
      amount += converted;
    }
  }
  return {
    currency,
    amount,
    unconverted: [...unconverted]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([code, sum]) => ({ currency: code, amount: sum })),
  };
}
