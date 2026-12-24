import { CLICK_ENV } from "../helpers/clicks";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type CanonicalBillingEvent,
  recordAndApplyCanonicalEvent,
} from "~/server/billing/canonical";
import type { Database } from "~/server/db/index";
import {
  commissionEntries,
  exchangeRates,
  referralCodes,
  settings,
} from "~/server/db/schema/index";
import { type JobDeps, runExchangeRatesJob } from "~/server/jobs/index";
import type { JobSender } from "~/server/queue";
import { analyticsReport } from "~/server/services/analytics";
import {
  ECB_DAILY_RATES_URL,
  parseEcbDailyRates,
  readReportCurrency,
} from "~/server/services/exchange-rates";
import { adminOverview, portalOverview } from "~/server/services/queries";
import { findActiveCode, recordClick } from "~/server/tracking/clicks";
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";

const NOW = new Date("2026-06-10T12:00:00.000Z");

/** The shape of the ECB's eurofxref-daily.xml, with round rates. */
const ECB_XML = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
  <gesmes:subject>Reference rates</gesmes:subject>
  <Cube>
    <Cube time='2026-06-09'>
      <Cube currency='USD' rate='1.25'/>
      <Cube currency='JPY' rate='160'/>
      <Cube currency='AUD' rate='1.6'/>
      <Cube currency='GBP' rate='0.8'/>
    </Cube>
  </Cube>
</gesmes:Envelope>`;

describe("ECB daily rates", () => {
  it("reads the date and the units per euro", () => {
    const { date, rates } = parseEcbDailyRates(ECB_XML);
    expect(date).toBe("2026-06-09");
    expect(Object.fromEntries(rates)).toEqual({ usd: 1.25, jpy: 160, aud: 1.6, gbp: 0.8, eur: 1 });
  });

  it("refuses a page without rates", () => {
    expect(() => parseEcbDailyRates("<html>maintenance</html>")).toThrow(/no date/);
  });
});

/**
 * Commissions keep the currency they were paid in on every platform. The display currency only
 * changes how reports add them up: converted at the ECB rates, with currencies it has no rate for
 * listed apart. Before one is chosen, totals use the most common currency and list the others.
 */
describe("display currency", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let clickId = "";
  let partnerId = "";
  let seq = 0;
  let fetched = 0;
  const fetchedUrls: string[] = [];
  const earned: string[] = [];
  const undecided: boolean[] = [];
  const jobs: JobSender = { send: async () => "job" };
  const ecb: typeof fetch = async (input) => {
    fetched += 1;
    fetchedUrls.push(input instanceof Request ? input.url : input.toString());
    return new Response(ECB_XML, { status: 200 });
  };

  const jobDeps = (): JobDeps => ({
    db,
    promotionCodes: null,
    mailer: null,
    appUrl: null,
    jobs,
    authSecret: "x".repeat(32),
    fetch: ecb,
    now: () => NOW,
  });

  const pay = (currency: string, amountMinor: number): CanonicalBillingEvent => {
    seq += 1;
    return {
      kind: "transaction.succeeded",
      provider: "revenuecat",
      eventId: `evt_fx_${seq}`,
      eventType: "PURCHASE",
      environment: "Sandbox",
      transactionId: `rc:fx_${seq}`,
      originalTransactionId: `rc:fx_orig_${seq}`,
      customerKey: `rc:fx_orig_${seq}`,
      candidateCustomerKeys: [`rc:fx_orig_${seq}`],
      paymentKey: `rc:fx_${seq}`,
      productId: "pro_monthly",
      amountMinor,
      currency,
      occurredAt: NOW,
      attribution: { clickId },
    };
  };

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    const programId = await createProgramForTest(db, {
      name: "Worldwide",
      destinationUrl: "https://app.example.com/",
      rate: { type: "percent", bps: 3000 },
      webProductIds: [],
    });
    partnerId = await createPartnerForTest(db, programId, {
      name: "Glo Bal",
      email: "glo@example.com",
    });
    const [code] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    clickId = await recordClick(
      { db, env: CLICK_ENV },
      {
        code: (await findActiveCode(db, code?.code ?? ""))!,
        source: "snippet",
        landingUrl: "https://app.example.com/?via=global",
        userAgent: "Mozilla/5.0",
      },
    );
    // 30% of each: $10.00 twice, ¥1,500, A$9.99, and ₫100,000 (no ECB rate).
    for (const [currency, amount] of [
      ["usd", 1_000],
      ["usd", 1_000],
      ["jpy", 1_500],
      ["aud", 999],
      ["vnd", 100_000],
    ] as const) {
      const applied = await recordAndApplyCanonicalEvent({
        db,
        jobs,
        env: { AUTH_SECRET: "x".repeat(32) },
        event: pay(currency, amount),
        now: NOW,
      });
      earned.push(applied.outcome.result);
      undecided.push((await readReportCurrency(db, { fetch: ecb, now: NOW })).undecided);
    }
  });

  afterAll(async () => {
    await drop?.();
  });

  // Chosen currency, cached rates and the fetch counter are shared mutable state:
  // reset them per test so order does not matter.
  beforeEach(async () => {
    fetched = 0;
    fetchedUrls.length = 0;
    await db.update(settings).set({ displayCurrency: null }).where(eq(settings.id, 1));
    await db.delete(exchangeRates);
  });

  it("every commission keeps the currency it was paid in", async () => {
    expect(earned).toEqual(["earned", "earned", "earned", "earned", "earned"]);
    const rows = await db.select().from(commissionEntries);
    expect(rows.map((row) => `${row.amount} ${row.currency}`).toSorted()).toEqual([
      "299 aud",
      "300 usd",
      "300 usd",
      "30000 vnd",
      "450 jpy",
    ]);
  });

  it("before a display currency is chosen, totals use the most common currency and fetch nothing", async () => {
    expect(await runExchangeRatesJob(jobDeps())).toEqual({
      skipped: true,
      reason: "no_display_currency",
    });
    const report = await readReportCurrency(db, { fetch: ecb, now: NOW });
    expect(fetched).toBe(0);
    expect(report).toMatchObject({
      currency: "usd",
      chosen: false,
      undecided: true,
      rateDate: null,
    });
    const overview = await adminOverview(db, NOW, report);
    expect(overview.reportCurrency).toEqual({
      currency: "usd",
      chosen: false,
      undecided: true,
      rateDate: null,
    });
    expect(overview.commission30).toEqual({
      currency: "usd",
      amount: 600,
      unconverted: [
        { currency: "aud", amount: 299 },
        { currency: "jpy", amount: 450 },
        { currency: "vnd", amount: 30_000 },
      ],
    });
    expect(overview.owed.pending.amount).toBe(600);
  });

  it("there is a currency to choose only once commissions are in a second one", () => {
    // After each payment: usd, usd, jpy, aud, vnd.
    expect(undecided).toEqual([false, false, true, true, true]);
  });

  it("with a display currency, reports convert at the ECB rates and list what they cannot", async () => {
    await db.update(settings).set({ displayCurrency: "eur" }).where(eq(settings.id, 1));
    const report = await readReportCurrency(db, { fetch: ecb, now: NOW });
    expect(fetched).toBe(1);
    expect(report).toMatchObject({ currency: "eur", chosen: true, rateDate: "2026-06-09" });

    // $6.00 → €4.80, ¥450 → €2.81, A$2.99 → €1.87.
    const commission = {
      currency: "eur",
      amount: 480 + 281 + 187,
      unconverted: [{ currency: "vnd", amount: 30_000 }],
    };
    const overview = await adminOverview(db, NOW, report);
    expect(overview.commission30).toEqual(commission);
    expect(overview.owed.pending).toEqual(commission);
    expect(overview.owed.approved.amount).toBe(0);
    // Revenue: $20.00 → €16.00, ¥1,500 → €9.38, A$9.99 → €6.24.
    expect(overview.revenue30).toMatchObject({ currency: "eur", amount: 1_600 + 938 + 624 });
    expect(overview.commission.reduce((sum, day) => sum + day.value, 0)).toBe(948);

    const analytics = await analyticsReport(db, { days: 30, now: NOW, report });
    expect(analytics.reportCurrency).toEqual({
      currency: "eur",
      chosen: true,
      undecided: false,
      rateDate: "2026-06-09",
    });
    expect(analytics.totals.total.commission).toEqual(commission);
    // The per-currency rows stay as paid.
    expect(analytics.totals.money.find((row) => row.currency === "jpy")).toMatchObject({
      revenue: 1_500,
      commission: 450,
    });

    const portal = await portalOverview(db, partnerId, NOW, report);
    expect(portal.earned30).toEqual(commission);
    // Balances (and so payouts) stay per currency.
    expect(portal.balances.map((row) => `${row.currency} ${row.pending}`)).toEqual([
      "aud 299",
      "jpy 450",
      "usd 600",
      "vnd 30000",
    ]);
  });

  it("the daily job refreshes the rates once a display currency is chosen", async () => {
    await db.update(settings).set({ displayCurrency: "eur" }).where(eq(settings.id, 1));
    expect(await runExchangeRatesJob(jobDeps())).toEqual({ date: "2026-06-09", currencies: 5 });
    expect(fetched).toBe(1);
    expect(new Set(fetchedUrls)).toEqual(new Set([ECB_DAILY_RATES_URL]));
    // Fresh rates are not fetched again for a page.
    await readReportCurrency(db, { fetch: ecb });
    expect(fetched).toBe(1);
  });

  it("another display currency converts the same way", async () => {
    await db.update(settings).set({ displayCurrency: "gbp" }).where(eq(settings.id, 1));
    const report = await readReportCurrency(db, { fetch: ecb, now: NOW });
    const overview = await adminOverview(db, NOW, report);
    // $6.00 → £3.84, ¥450 → £2.25, A$2.99 → £1.50.
    expect(overview.commission30).toMatchObject({ currency: "gbp", amount: 384 + 225 + 150 });
  });
});
