/**
 * Click analytics live behind this interface. The default implementation is Postgres, with
 * counters kept as clicks are recorded (apps/app); Tinybird or ClickHouse can implement the same
 * contract later.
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
  occurredAt: Date;
};

/** Whole UTC days, from the day of `from` to the day of `to`. */
export type AnalyticsRange = {
  from: Date;
  to: Date;
  partnerId?: string;
  /** Limits to these partners; an empty list matches nothing. */
  partnerIds?: readonly string[];
};

export type DailyClicks = { day: string; clicks: number; visits: number };

/**
 * Stands for the referrers or channels a store no longer tells apart. Browsers send both, so the
 * number of distinct ones is up to whoever calls the click route.
 */
export const OTHER_CLICK_SOURCES = "(other)";

/** `referrerHost` is null when the browser sent none. */
export type ReferrerCount = { referrerHost: string | null; visits: number };

export type ChannelCount = { channel: string; clicks: number; visits: number };

export interface AnalyticsStore {
  recordClick(event: ClickEvent): Promise<void>;
  /** Clicks (all) and visits (non-bot) per day, zero-filled. */
  dailyClicks(range: AnalyticsRange): Promise<DailyClicks[]>;
  topReferrers(range: AnalyticsRange, limit: number): Promise<ReferrerCount[]>;
  topChannels(range: AnalyticsRange, limit: number): Promise<ChannelCount[]>;
}
