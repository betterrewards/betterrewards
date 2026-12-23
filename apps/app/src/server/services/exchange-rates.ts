import {
  type CurrencyAmount,
  convertMinorUnits,
  type DisplayTotal,
  type ExchangeRates,
  totalInCurrency,
} from "@betterrewards/core";
import { desc, sql } from "drizzle-orm";
import type { Database } from "../db/index";
import { commissionEntries, exchangeRates } from "../db/schema/index";
import { readSettings } from "./settings";

// Reference rates for showing reports in the owner's display currency. Nothing is converted for
// commissions or payouts: those stay in the currency they were paid in.

/** The European Central Bank's daily reference rates (about 30 currencies, against the euro). */
export const ECB_DAILY_RATES_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";

/** Rates older than this are refreshed when a page needs them. */
const STALE_MS = 3 * 24 * 60 * 60 * 1000;

/** Parses the ECB daily XML: its date, and units per euro by lowercase currency. */
export function parseEcbDailyRates(xml: string): { date: string; rates: Map<string, number> } {
  const date = /time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  if (!date) throw new Error("ECB rates: no date");
  const rates = new Map<string, number>();
  for (const match of xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) {
    const rate = Number(match[2]);
    if (match[1] && Number.isFinite(rate) && rate > 0) rates.set(match[1].toLowerCase(), rate);
  }
  if (rates.size === 0) throw new Error("ECB rates: none");
  rates.set("eur", 1);
  return { date, rates };
}

/** Fetches today's ECB rates and stores them. */
export async function refreshExchangeRates(
  db: Database,
  fetchFn: typeof fetch = fetch,
): Promise<{ date: string; currencies: number }> {
  const response = await fetchFn(ECB_DAILY_RATES_URL, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`ECB rates: HTTP ${response.status}`);
  const { date, rates } = parseEcbDailyRates(await response.text());
  await db
    .insert(exchangeRates)
    .values([...rates].map(([currency, perEur]) => ({ currency, perEur, rateDate: date })))
    .onConflictDoUpdate({
      target: exchangeRates.currency,
      set: {
        perEur: sql`excluded.per_eur`,
        rateDate: sql`excluded.rate_date`,
        updatedAt: new Date(),
      },
    });
  return { date, currencies: rates.size };
}

export type DisplayCurrency = {
  /** The owner's display currency; null until chosen. */
  currency: string | null;
  rates: ExchangeRates;
  /** The day of the rates (YYYY-MM-DD); null when none are stored. */
  rateDate: string | null;
};

/** The display currency and the stored rates, refreshed first when missing or stale. */
export async function readDisplayCurrency(
  db: Database,
  options: { fetch?: typeof fetch; now?: Date; refresh?: boolean } = {},
): Promise<DisplayCurrency> {
  const row = await readSettings(db);
  const currency = row?.displayCurrency ?? null;
  let stored = await db.select().from(exchangeRates);
  const newest = stored.reduce((max, rate) => Math.max(max, rate.updatedAt.getTime()), 0);
  const now = options.now ?? new Date();
  if (currency && options.refresh !== false && now.getTime() - newest > STALE_MS) {
    try {
      await refreshExchangeRates(db, options.fetch);
      stored = await db.select().from(exchangeRates);
    } catch (error) {
      // Reports still show each currency; the total waits for rates.
      console.error("[exchange-rates] refresh failed", error);
    }
  }
  return {
    currency,
    rates: new Map(stored.map((rate) => [rate.currency, rate.perEur])),
    rateDate: stored.reduce<string | null>(
      (latest, rate) => (latest === null || rate.rateDate > latest ? rate.rateDate : latest),
      null,
    ),
  };
}

/**
 * The currency reports total in: the owner's display currency, converted at the stored rates.
 * Until one is chosen, the currency most commissions are in, with nothing converted: amounts in
 * other currencies are listed apart instead of being added up.
 */
export type ReportCurrency = {
  currency: string;
  /** True for a chosen display currency. */
  chosen: boolean;
  /** None is chosen and commissions are in several currencies: choosing one would add them up. */
  undecided: boolean;
  /** The day of the rates used; null when nothing is converted. */
  rateDate: string | null;
  rates: ExchangeRates;
};

/** What the pages show about the report currency (the rates stay on the server). */
export type ReportCurrencyLabel = Pick<
  ReportCurrency,
  "currency" | "chosen" | "undecided" | "rateDate"
>;

export async function readReportCurrency(
  db: Database,
  options: { fetch?: typeof fetch; now?: Date } = {},
): Promise<ReportCurrency> {
  const display = await readDisplayCurrency(db, options);
  if (display.currency) {
    return {
      currency: display.currency,
      chosen: true,
      undecided: false,
      rateDate: display.rateDate,
      rates: display.rates,
    };
  }
  const [common, other] = await db
    .select({ currency: commissionEntries.currency })
    .from(commissionEntries)
    .groupBy(commissionEntries.currency)
    .orderBy(desc(sql`count(*)`), commissionEntries.currency)
    .limit(2);
  return {
    currency: common?.currency ?? "usd",
    chosen: false,
    undecided: other !== undefined,
    rateDate: null,
    rates: new Map(),
  };
}

export const reportCurrencyLabel = (report: ReportCurrency): ReportCurrencyLabel => ({
  currency: report.currency,
  chosen: report.chosen,
  undecided: report.undecided,
  rateDate: report.rateDate,
});

/** Amounts in several currencies as one total in the report currency. */
export const inReportCurrency = (
  report: ReportCurrency,
  amounts: readonly CurrencyAmount[],
): DisplayTotal => totalInCurrency(amounts, report.currency, report.rates);

/** One amount in the report currency; null without a rate. */
export const toReportCurrency = (report: ReportCurrency, amount: number, currency: string) =>
  convertMinorUnits(amount, currency, report.currency, report.rates);

/**
 * The currency a payout method pays out in, when it is fixed and known: Alipay pays CNY, a
 * structured local bank account its own currency. Null when it follows the commission.
 */
export function payeeCurrency(payee: {
  method: string;
  structured?: { kind: string; currency?: string } | null;
}): string | null {
  if (payee.method === "alipay") return "cny";
  const currency = payee.structured?.currency;
  return currency && /^[A-Z]{3}$/.test(currency) ? currency.toLowerCase() : null;
}

/**
 * About how much `amount` comes to in the partner's payout currency, at the stored reference
 * rates (no refresh: it is an estimate on a page). Null when the currencies match or no rate.
 */
export async function estimateInCurrency(
  db: Database,
  amount: number,
  from: string,
  to: string | null,
): Promise<{ amount: number; currency: string; rateDate: string | null } | null> {
  if (!to || to === from.toLowerCase() || amount <= 0) return null;
  const display = await readDisplayCurrency(db, { refresh: false });
  const converted = convertMinorUnits(amount, from, to, display.rates);
  return converted === null
    ? null
    : { amount: converted, currency: to, rateDate: display.rateDate };
}
