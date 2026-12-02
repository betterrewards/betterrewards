import { type ExchangeRates, type DisplayTotal, totalInCurrency } from "@betterrewards/core";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../db/index";
import { exchangeRates, settings } from "../db/schema/index";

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
  const response = await fetchFn(ECB_DAILY_RATES_URL);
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
  const [row] = await db
    .select({ displayCurrency: settings.displayCurrency })
    .from(settings)
    .where(eq(settings.id, 1));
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

/** A per-currency total shown in the display currency, with its rate date; null if none set. */
export function displayTotal(
  display: DisplayCurrency,
  amounts: readonly { currency: string; amount: number }[],
): (DisplayTotal & { rateDate: string | null }) | null {
  if (!display.currency) return null;
  return {
    ...totalInCurrency(amounts, display.currency, display.rates),
    rateDate: display.rateDate,
  };
}
