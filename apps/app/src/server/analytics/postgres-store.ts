import type {
  AnalyticsRange,
  AnalyticsStore,
  ClickEvent,
  DailyClicks,
  ReferrerCount,
} from "@betterrewards/core";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../db/index";
import { clicks } from "../db/schema/index";

/**
 * Default AnalyticsStore: the `clicks` table plus SQL rollups. Another backend (Tinybird,
 * ClickHouse) can implement the same interface; attribution never reads analytics.
 */
export function createPostgresAnalyticsStore(db: Database): AnalyticsStore {
  return {
    async recordClick(event: ClickEvent) {
      await db.insert(clicks).values({
        id: event.clickId,
        partnerId: event.partnerId,
        code: event.code,
        source: event.source,
        landingUrl: event.landingUrl,
        referrer: event.referrer,
        referrerHost: event.referrer ? safeHost(event.referrer) : null,
        channel: event.channel ?? null,
        country: event.country,
        isBot: event.isBot,
        createdAt: event.occurredAt,
      });
    },

    async dailyClicks(range: AnalyticsRange): Promise<DailyClicks[]> {
      // Whole UTC days from the day of `from` to the day of `to`. The clicks are filtered on
      // created_at itself, so the (partner_id, created_at) and created_at indexes apply; the days
      // are counted once, then laid over the calendar.
      const firstDay = sql`date_trunc('day', ${range.from}::timestamptz at time zone 'UTC')`;
      const lastDay = sql`date_trunc('day', ${range.to}::timestamptz at time zone 'UTC')`;
      const result = await db.execute<{ day: string; clicks: number; visits: number }>(sql`
        select to_char(d.day, 'YYYY-MM-DD') as day,
               coalesce(c.clicks, 0)::int as clicks,
               coalesce(c.visits, 0)::int as visits
        from generate_series(${firstDay}, ${lastDay}, interval '1 day') as d(day)
        left join (
          select date_trunc('day', created_at at time zone 'UTC') as day,
                 count(*) as clicks,
                 count(*) filter (where not is_bot) as visits
          from ${clicks}
          where created_at >= (${firstDay}) at time zone 'UTC'
            and created_at < (${lastDay} + interval '1 day') at time zone 'UTC'
            and source <> 'code'
            ${partnerFilter(range, sql`partner_id`)}
          group by 1
        ) c on c.day = d.day
        order by d.day`);
      return result.rows;
    },

    async topReferrers(range: AnalyticsRange, limit: number): Promise<ReferrerCount[]> {
      const result = await db.execute<{ referrerHost: string | null; visits: number }>(sql`
        select referrer_host as "referrerHost", count(*)::int as visits
        from ${clicks}
        where created_at >= ${range.from} and created_at <= ${range.to} and not is_bot
          and source <> 'code'
          ${partnerFilter(range, sql`partner_id`)}
        group by referrer_host
        order by visits desc
        limit ${limit}`);
      return result.rows;
    },
  };
}

function partnerFilter(range: AnalyticsRange, column: SQL): SQL {
  if (range.partnerIds) {
    return range.partnerIds.length > 0
      ? sql`and ${column} in ${[...range.partnerIds]}`
      : sql`and false`;
  }
  return range.partnerId ? sql`and ${column} = ${range.partnerId}` : sql``;
}

function safeHost(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}
