import { createClickId, OTHER_CLICK_SOURCES } from "@betterrewards/core";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createPostgresAnalyticsStore,
  MAX_CLICK_SOURCES_PER_DAY,
} from "~/server/analytics/postgres-store";
import type { Database } from "~/server/db/index";
import { clickDaily, clicks, clickSourcesDaily, partners } from "~/server/db/schema/index";
import { dailyReport } from "~/server/services/instance-info";
import { clickAt } from "../helpers/clicks";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { createTestDatabase } from "../helpers/test-db";

const DAY = "2026-06-15";
const NOON = `${DAY}T12:00:00.000Z`;

describe("click counters", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let programId: string;
  let partnerId: string;

  beforeEach(async () => {
    ({ db, drop } = await createTestDatabase());
    await seedUser(db);
    programId = await createProgramForTest(db);
    partnerId = await createPartnerForTest(db, programId);
  });

  afterEach(async () => {
    await drop();
  });

  const range = () => ({ from: new Date(NOON), to: new Date(NOON), partnerId });
  const sources = () =>
    db
      .select({
        kind: clickSourcesDaily.kind,
        value: clickSourcesDaily.value,
        clicks: clickSourcesDaily.clicks,
        visits: clickSourcesDaily.visits,
        landingPage: clickSourcesDaily.landingPage,
      })
      .from(clickSourcesDaily)
      .orderBy(clickSourcesDaily.kind, clickSourcesDaily.value);

  it("counts each click by its UTC day, bots and entered codes apart", async () => {
    await clickAt(db, { partnerId, at: `${DAY}T23:59:59.999Z` });
    await clickAt(db, { partnerId, at: `${DAY}T00:00:00.000Z`, bot: true });
    await clickAt(db, { partnerId, at: NOON, source: "code" });
    await clickAt(db, { partnerId, at: "2026-06-16T00:00:00.000Z" });

    expect(await db.select().from(clickDaily).orderBy(clickDaily.day)).toMatchObject([
      // The latest click, not the last one recorded.
      {
        day: DAY,
        clicks: 2,
        visits: 1,
        codeEntries: 1,
        lastClickAt: new Date(`${DAY}T23:59:59.999Z`),
      },
      { day: "2026-06-16", clicks: 1, visits: 1, codeEntries: 0 },
    ]);
    expect(await db.$count(clicks)).toBe(4);
  });

  it("counts where clicks came from, bots for channels only", async () => {
    const landingUrl = "https://saas.example.com/pricing?via=ada&gclid=abc&utm_medium=cpc";
    await clickAt(db, {
      partnerId,
      at: NOON,
      referrer: "https://news.example.net/post?id=1",
      channel: "newsletter",
      landingUrl,
    });
    await clickAt(db, { partnerId, at: NOON, channel: "newsletter", landingUrl, bot: true });
    await clickAt(db, { partnerId, at: NOON });
    await clickAt(db, { partnerId, at: NOON, source: "code" });

    expect(await sources()).toEqual([
      { kind: "referrer", value: "", clicks: 1, visits: 1, landingPage: null },
      { kind: "referrer", value: "news.example.net", clicks: 1, visits: 1, landingPage: null },
      { kind: "channel", value: "newsletter", clicks: 2, visits: 1, landingPage: null },
      {
        kind: "ad",
        value: "gclid,utm_medium",
        clicks: 1,
        visits: 1,
        landingPage: "https://saas.example.com/pricing",
      },
    ]);
    const store = createPostgresAnalyticsStore(db);
    expect(await store.topReferrers(range(), 10)).toEqual([
      { referrerHost: null, visits: 1 },
      { referrerHost: "news.example.net", visits: 1 },
    ]);
    expect(await store.topChannels(range(), 10)).toEqual([
      { channel: "newsletter", clicks: 2, visits: 1 },
    ]);
  });

  it("loses no click to others at the same moment", async () => {
    await Promise.all(
      Array.from({ length: 60 }, (_, index) =>
        clickAt(db, {
          partnerId,
          at: NOON,
          referrer: `https://site${index % 3}.example.net/`,
          channel: `tag${index % 2}`,
        }),
      ),
    );
    const store = createPostgresAnalyticsStore(db);
    expect(await store.dailyClicks(range())).toEqual([{ day: DAY, clicks: 60, visits: 60 }]);
    expect((await store.topReferrers(range(), 10)).map((row) => row.visits)).toEqual([20, 20, 20]);
    expect((await store.topChannels(range(), 10)).map((row) => row.clicks)).toEqual([30, 30]);
  });

  it("names a limited number of referrers a day and counts the rest together", async () => {
    await db.insert(clickSourcesDaily).values(
      Array.from({ length: MAX_CLICK_SOURCES_PER_DAY }, (_, index) => ({
        partnerId,
        day: DAY,
        kind: "referrer" as const,
        value: `site${index}.example.net`,
        clicks: 1,
        visits: 1,
      })),
    );
    await clickAt(db, { partnerId, at: NOON, referrer: "https://made-up-1.example.org/" });
    await clickAt(db, { partnerId, at: NOON, referrer: "https://made-up-2.example.org/" });
    // One already named still counts by name, and other kinds have room of their own.
    await clickAt(db, {
      partnerId,
      at: NOON,
      referrer: "https://site7.example.net/",
      channel: "newsletter",
    });

    const store = createPostgresAnalyticsStore(db);
    expect(await store.topReferrers(range(), 2)).toEqual([
      { referrerHost: OTHER_CLICK_SOURCES, visits: 2 },
      { referrerHost: "site7.example.net", visits: 2 },
    ]);
    expect(await store.topChannels(range(), 10)).toMatchObject([{ channel: "newsletter" }]);
    expect(await db.$count(clickSourcesDaily)).toBe(MAX_CLICK_SOURCES_PER_DAY + 2);
  });

  it("records and counts a click, or neither", async () => {
    const event = {
      clickId: createClickId(),
      partnerId,
      code: "ada",
      source: "snippet" as const,
      landingUrl: null,
      referrer: null,
      country: null,
      isBot: false,
      occurredAt: new Date(NOON),
    };
    const store = createPostgresAnalyticsStore(db);
    await store.recordClick(event);
    await expect(store.recordClick(event)).rejects.toMatchObject({ cause: { code: "23505" } });
    expect(await store.dailyClicks(range())).toEqual([{ day: DAY, clicks: 1, visits: 1 }]);
  });

  it("reports a day's visits, and partners with a visit or an entered code as active", async () => {
    const [withCode, withBot] = [
      await createPartnerForTest(db, programId),
      await createPartnerForTest(db, programId),
    ];
    await clickAt(db, { partnerId, at: NOON });
    await clickAt(db, { partnerId, at: NOON, bot: true });
    await clickAt(db, { partnerId: withCode, at: NOON, source: "code" });
    await clickAt(db, { partnerId: withBot, at: NOON, bot: true });
    expect(await dailyReport(db, new Date(NOON))).toMatchObject({ clicks: 1, activePartners: 2 });
  });

  it("goes with the partner", async () => {
    await clickAt(db, { partnerId, at: NOON, channel: "newsletter" });
    await db.delete(partners).where(eq(partners.id, partnerId));
    expect(await db.$count(clickDaily)).toBe(0);
    expect(await db.$count(clickSourcesDaily)).toBe(0);
  });
});
