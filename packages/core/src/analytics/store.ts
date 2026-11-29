/**
 * Click analytics live behind this interface. The default implementation is a Postgres table
 * with SQL rollups (apps/app); Tinybird or ClickHouse can implement the same contract later.
 */
export type ClickEvent = {
  clickId: string;
  partnerId: string;
  /** `?via=` code, short-link slug, or manually entered referral/coupon code. */
  code: string;
  /** `snippet` / `short_link` count toward click funnel metrics; `code` is attribution-only. */
  source: "snippet" | "short_link" | "code";
  landingUrl: string | null;
  referrer: string | null;
  /** The partner's own tag from the link. */
  channel?: string | null;
  /** ISO 3166-1 alpha-2, when known from a trusted proxy header. */
  country: string | null;
  isBot: boolean;
  /** Keyed hash of the client IP; the raw IP is never stored. */
  ipHash: string | null;
  occurredAt: Date;
};

export type AnalyticsRange = {
  from: Date;
  to: Date;
  partnerId?: string;
  /** Limits to these partners; an empty list matches nothing. */
  partnerIds?: readonly string[];
};

export type DailyClicks = { day: string; clicks: number; visits: number };

export type ReferrerCount = { referrerHost: string | null; visits: number };

export interface AnalyticsStore {
  recordClick(event: ClickEvent): Promise<void>;
  /** Clicks (all) and visits (non-bot) per UTC day, inclusive range, zero-filled. */
  dailyClicks(range: AnalyticsRange): Promise<DailyClicks[]>;
  topReferrers(range: AnalyticsRange, limit: number): Promise<ReferrerCount[]>;
}
