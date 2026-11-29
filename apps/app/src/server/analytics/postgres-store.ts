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
        ipHash: event.ipHash,
        createdAt: event.occurredAt,
      });
    },

    async dailyClicks(range: AnalyticsRange): Promise<DailyClicks[]> {
      const result = await db.execute<{ day: string; clicks: number; visits: number }>(sql`
        select to_char(d.day, 'YYYY-MM-DD') as day,
               coalesce(count(c.id), 0)::int as clicks,
               coalesce(count(c.id) filter (where not c.is_bot), 0)::int as visits
        from generate_series(
               date_trunc('day', ${range.from}::timestamptz at time zone 'UTC'),
               date_trunc('day', ${range.to}::timestamptz at time zone 'UTC'),
               interval '1 day') as d(day)
        left join ${clicks} c
          on (c.created_at at time zone 'UTC') >= d.day
         and (c.created_at at time zone 'UTC') < d.day + interval '1 day'
         and c.source <> 'code'
         ${partnerFilter(range, sql`c.partner_id`)}
        group by d.day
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
