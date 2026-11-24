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

/**
 * The payout a commission lands in when it becomes payable at `availableAt`: the first payout
 * day after the day it clears (the approval and the batch both run daily, so a commission that
 * clears on a payout day itself is counted in the following one).
 */
export function expectedPayoutDate(day: number, availableAt: Date): Date {
  return nextPayoutDate(day, new Date(availableAt.getTime() + 86_400_000));
}

/** Whether a batch is due on this UTC day. */
export function isPayoutDay(day: number | null, now: Date): boolean {
  return day !== null && now.getUTCDate() === day;
}
