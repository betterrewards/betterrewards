/**
 * The next date a payout batch is prepared, for a day of the month from 1 to 28 (every month
 * has those days). Today counts until the batch has run, so partners never see a skipped month.
 */
export function nextPayoutDate(day: number, now: Date): Date {
  const thisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day));
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return thisMonth.getTime() >= today.getTime()
    ? thisMonth
    : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, day));
}

/** Whether a batch is due on this UTC day. */
export function isPayoutDay(day: number | null, now: Date): boolean {
  return day !== null && now.getUTCDate() === day;
}
