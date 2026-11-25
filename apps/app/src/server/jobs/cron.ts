// A small UTC matcher for the 5-field cron expressions in *_CRON settings, used by the
// Cloudflare cron tick (in Docker, pg-boss evaluates the same expressions itself).
// Supports numbers, `*`, ranges `a-b`, lists `a,b` and steps `*/n` or `a-b/n`.

export type CronSpec = {
  minutes: ReadonlySet<number>;
  hours: ReadonlySet<number>;
  days: ReadonlySet<number>;
  months: ReadonlySet<number>;
  weekdays: ReadonlySet<number>;
  /** Day of month and day of week were both restricted: either one matching is enough. */
  eitherDay: boolean;
};

const FIELDS = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
] as const;

function parseField(value: string, min: number, max: number): Set<number> | null {
  const result = new Set<number>();
  for (const part of value.split(",")) {
    const match = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) return null;
    const step = match[4] === undefined ? 1 : Number(match[4]);
    let from = min;
    let to = max;
    if (match[1] !== "*") {
      from = Number(match[2]);
      // A single value with a step (`5/15`) runs from that value to the end of the range.
      to = match[3] === undefined ? (match[4] === undefined ? from : max) : Number(match[3]);
    }
    if (step < 1 || from < min || to > max || from > to) return null;
    for (let n = from; n <= to; n += step) result.add(n);
  }
  return result;
}

/** Null when the expression is not a supported 5-field cron. */
export function parseCron(expression: string): CronSpec | null {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const sets: Set<number>[] = [];
  for (const [index, [min, max]] of FIELDS.entries()) {
    const set = parseField(parts[index] ?? "", min, max);
    if (!set) return null;
    sets.push(set);
  }
  const [minutes, hours, days, months, weekdays] = sets;
  if (!minutes || !hours || !days || !months || !weekdays) return null;
  // Sunday is both 0 and 7.
  if (weekdays.has(7)) weekdays.add(0);
  return {
    minutes,
    hours,
    days,
    months,
    weekdays,
    // As in Vixie cron, a field starting with "*" counts as unrestricted for this rule.
    eitherDay: !(parts[2] ?? "*").startsWith("*") && !(parts[4] ?? "*").startsWith("*"),
  };
}

export function cronMatches(spec: CronSpec, at: Date): boolean {
  if (!spec.minutes.has(at.getUTCMinutes()) || !spec.hours.has(at.getUTCHours())) return false;
  if (!spec.months.has(at.getUTCMonth() + 1)) return false;
  const day = spec.days.has(at.getUTCDate());
  const weekday = spec.weekdays.has(at.getUTCDay());
  return spec.eitherDay ? day || weekday : day && weekday;
}

const MINUTE_MS = 60_000;
/** How far back a tick looks for missed schedules (after an outage, a daily job still runs). */
export const MAX_CATCH_UP_MS = 24 * 60 * MINUTE_MS;

/**
 * Whether the schedule fell due in (after, until]: at least one matching minute since the
 * previous tick. Ticks may be late or irregular (Vercel Hobby jitters by up to 15 minutes).
 */
export function cronDueBetween(spec: CronSpec, after: Date, until: Date): boolean {
  const end = Math.floor(until.getTime() / MINUTE_MS) * MINUTE_MS;
  const earliest = Math.max(after.getTime(), end - MAX_CATCH_UP_MS);
  // The first whole minute strictly after `after`.
  let minute = Math.floor(earliest / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  for (; minute <= end; minute += MINUTE_MS) {
    if (cronMatches(spec, new Date(minute))) return true;
  }
  return false;
}
