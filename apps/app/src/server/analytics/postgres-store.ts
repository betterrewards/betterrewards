import {
  type AnalyticsRange,
  type AnalyticsStore,
  type ChannelCount,
  type ClickEvent,
  type DailyClicks,
  landingPageWithoutQuery,
  OTHER_CLICK_SOURCES,
  paidSearchParameters,
  type ReferrerCount,
} from "@betterrewards/core";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../db/index";
import { clickDaily, clicks, clickSourcesDaily } from "../db/schema/index";

/**
 * Different referrers, channels or ad parameters counted by name for one partner and day; further
 * ones count as {@link OTHER_CLICK_SOURCES}. Anyone can send a made-up referrer, so without a
 * limit they decide how large the table gets.
 */
export const MAX_CLICK_SOURCES_PER_DAY = 200;
/** A host name has at most 253 characters, but a URL parses with more. */
const MAX_SOURCE_LENGTH = 255;

/** The UTC day a counter row stands for. */
export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

/**
 * Default AnalyticsStore: a row in `clicks` for attribution, and counters per partner and day that
 * all reports read. Another backend (Tinybird, ClickHouse) can implement the same interface;
 * attribution never reads analytics.
 */
export function createPostgresAnalyticsStore(db: Database): AnalyticsStore {
  return {
    async recordClick(event: ClickEvent) {
      const referrerHost = event.referrer ? safeHost(event.referrer) : null;
      const day = utcDay(event.occurredAt);
      const isLink = event.source !== "code";
      const click = isLink ? 1 : 0;
      const visit = isLink && !event.isBot ? 1 : 0;
      const sources = sourcesOf(event, referrerHost);
      // One statement, so a click is recorded and counted or neither. The sources select from
      // `counted`: the partner's row of the day is locked before any of theirs, which leaves
      // simultaneous clicks nothing to deadlock on.
      await db.execute(sql`
        with recorded as (
          insert into ${clicks}
            (id, partner_id, code, source, landing_url, referrer, referrer_host, channel, country,
             is_bot, created_at)
          values (${event.clickId}, ${event.partnerId}, ${event.code}, ${event.source},
            ${event.landingUrl}, ${event.referrer}, ${referrerHost}, ${event.channel ?? null},
            ${event.country}, ${event.isBot}, ${event.occurredAt})
        ), counted as (
          insert into ${clickDaily} as d
            (partner_id, day, clicks, visits, code_entries, last_click_at)
          values (${event.partnerId}, ${day}, ${click}, ${visit}, ${1 - click}, ${event.occurredAt})
          on conflict (partner_id, day, tenant_id) do update set
            clicks = d.clicks + excluded.clicks,
            visits = d.visits + excluded.visits,
            code_entries = d.code_entries + excluded.code_entries,
            last_click_at = greatest(d.last_click_at, excluded.last_click_at)
          returning partner_id, day
        )
        ${sources.length > 0 ? countSources(sources, visit) : sql`select 1 from counted`}`);
    },

    async dailyClicks(range: AnalyticsRange): Promise<DailyClicks[]> {
      const result = await db.execute<{ day: string; clicks: number; visits: number }>(sql`
        select to_char(d.day, 'YYYY-MM-DD') as day,
               coalesce(c.clicks, 0)::int as clicks,
               coalesce(c.visits, 0)::int as visits
        from generate_series(${utcDay(range.from)}::timestamp, ${utcDay(range.to)}::timestamp,
          interval '1 day') as d(day)
        left join (
          select day, sum(clicks) as clicks, sum(visits) as visits
          from ${clickDaily}
          where ${inRange(range)}
          group by day
        ) c on c.day = d.day
        order by d.day`);
      return result.rows;
    },

    async topReferrers(range: AnalyticsRange, limit: number): Promise<ReferrerCount[]> {
      const result = await db.execute<{ referrerHost: string | null; visits: number }>(sql`
        select nullif(value, '') as "referrerHost", sum(visits)::int as visits
        from ${clickSourcesDaily}
        where kind = 'referrer' and ${inRange(range)}
        group by value
        order by visits desc, value
        limit ${limit}`);
      return result.rows;
    },

    async topChannels(range: AnalyticsRange, limit: number): Promise<ChannelCount[]> {
      const result = await db.execute<ChannelCount>(sql`
        select value as channel, sum(clicks)::int as clicks, sum(visits)::int as visits
        from ${clickSourcesDaily}
        where kind = 'channel' and ${inRange(range)}
        group by value
        order by clicks desc, value
        limit ${limit}`);
      return result.rows;
    },
  };
}

type Source = {
  kind: (typeof clickSourcesDaily.$inferSelect)["kind"];
  value: string;
  landingPage: string | null;
};

/** What a click counts under. Bots count for channels only: nothing else shows them. */
function sourcesOf(event: ClickEvent, referrerHost: string | null): Source[] {
  if (event.source === "code") return [];
  const sources: Source[] = [];
  const add = (kind: Source["kind"], value: string, landingPage: string | null = null) =>
    sources.push({ kind, value: value.slice(0, MAX_SOURCE_LENGTH), landingPage });
  if (event.channel) add("channel", event.channel);
  if (event.isBot) return sources;
  add("referrer", referrerHost ?? "");
  const adParameters = paidSearchParameters(event.landingUrl);
  if (event.landingUrl && adParameters.length > 0) {
    add("ad", adParameters.join(","), landingPageWithoutQuery(event.landingUrl));
  }
  return sources;
}

/** The insert into `click_sources_daily` that ends the statement of `recordClick`. */
function countSources(sources: Source[], visit: number): SQL {
  const rows = sources.map(
    ({ kind, value, landingPage }) =>
      sql`(${kind}::click_source_kind, ${value}::text, ${landingPage}::text)`,
  );
  const ofTheDay = sql`s.partner_id = c.partner_id and s.day = c.day and s.kind = v.kind`;
  return sql`
    insert into ${clickSourcesDaily} as t
      (partner_id, day, kind, value, clicks, visits, landing_page)
    select c.partner_id, c.day, v.kind,
      case
        when exists (select 1 from ${clickSourcesDaily} s where ${ofTheDay} and s.value = v.value)
          or (select count(*) from ${clickSourcesDaily} s where ${ofTheDay})
            < ${MAX_CLICK_SOURCES_PER_DAY}
        then v.value
        else ${OTHER_CLICK_SOURCES}
      end,
      1, ${visit}::int, v.landing_page
    from counted c cross join (values ${sql.join(rows, sql`, `)}) as v(kind, value, landing_page)
    on conflict (partner_id, day, kind, value, tenant_id) do update set
      clicks = t.clicks + excluded.clicks,
      visits = t.visits + excluded.visits`;
}

function inRange(range: AnalyticsRange): SQL {
  const days = sql`day between ${utcDay(range.from)} and ${utcDay(range.to)}`;
  if (range.partnerIds) {
    return range.partnerIds.length > 0
      ? sql`${days} and partner_id in ${[...range.partnerIds]}`
      : sql`false`;
  }
  return range.partnerId ? sql`${days} and partner_id = ${range.partnerId}` : days;
}

function safeHost(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}
