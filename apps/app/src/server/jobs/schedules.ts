import { z } from "zod";
import { QUEUES, type QueueName } from "../queue";

// When scheduled jobs run, as UTC cron expressions (empty = never). The Docker worker hands
// them to pg-boss; on Cloudflare the 6-hourly cron tick checks them (jobs/tick.ts).
//
// All defaults align to the 6-hour UTC grid (`00:00, 06:00, 12:00, 18:00`) so serverless Postgres
// (Neon) wakes up at most 4 times a day when idle; latency-sensitive work (Stripe events,
// notifications, initial webhook deliveries, outbound network sync) is enqueued directly by
// requests and worked immediately via `workAfterResponse`.

const cron = (fallback: string) =>
  z
    .string()
    .trim()
    .default(fallback)
    .refine((value) => value === "" || value.split(/\s+/).length === 5, "must be a 5-field cron");

export const scheduleEnvShape = {
  /** Approve pending commissions whose hold period has elapsed (hold periods are measured in days). */
  APPROVE_CRON: cron("0 */6 * * *"),
  /** Retry due outbound webhooks (initial delivery is enqueued immediately when a payout is paid). */
  WEBHOOK_DELIVERY_CRON: cron("0 */6 * * *"),
  /** Re-enqueue stalled billing events and prune expired rate limits / network nonces. */
  MAINTENANCE_CRON: cron("0 */6 * * *"),
  /** Archive programs past their end date and deactivate their promotion codes. */
  PROGRAM_SWEEP_CRON: cron("0 */6 * * *"),
  /** Create a payout batch automatically, e.g. "0 9 1 * *". Empty = only from the admin UI. */
  PAYOUT_BATCH_CRON: cron(""),
  /** Checks daily whether today is the payout day chosen in Settings. */
  PAYOUT_SCHEDULE_CRON: cron("0 6 * * *"),
  /** Poll submitted PayPal / Wise payouts as a webhook fallback. */
  PAYOUT_SYNC_CRON: cron("0 */6 * * *"),
  /** Twice-daily Apple App Store Notification History reconciliation (renewals, refunds, expirations). */
  APPLE_IAP_SYNC_CRON: cron("0 */12 * * *"),
  /** Twice-daily Google Play reconciliation (voided purchases + targeted subscription renewal polling). */
  GOOGLE_PLAY_SYNC_CRON: cron("0 */12 * * *"),
  /** Daily reference exchange rates (published by the ECB around 15:00 UTC; aligned to 18:00 UTC). */
  EXCHANGE_RATES_CRON: cron("0 18 * * *"),
  /** Daily App Store listing for the app link page (no-op without an App Store ID). */
  STORE_INFO_SYNC_CRON: cron("0 6 * * *"),
  /** Network sync (pull new applications; outbound changes push immediately) and the daily report. */
  NETWORK_SYNC_CRON: cron("0 */6 * * *"),
  NETWORK_REPORT_CRON: cron("0 0 * * *"),
};

export const scheduleEnvSchema = z.object(scheduleEnvShape);

export type ScheduleEnv = z.infer<typeof scheduleEnvSchema>;

export type JobSchedule = { queue: QueueName; cron: string };

/** Every scheduled queue with its expression; "" means unscheduled. */
export function jobSchedules(
  env: ScheduleEnv,
  options: { appUrl: string | undefined },
): JobSchedule[] {
  // Network jobs are no-ops unless connected (OAuth in the database or NETWORK_PRIVATE_KEY),
  // and can only connect with a public APP_URL.
  const network = Boolean(options.appUrl);
  return [
    { queue: QUEUES.approveDue, cron: env.APPROVE_CRON },
    { queue: QUEUES.webhookDelivery, cron: env.WEBHOOK_DELIVERY_CRON },
    { queue: QUEUES.maintenance, cron: env.MAINTENANCE_CRON },
    { queue: QUEUES.programSweep, cron: env.PROGRAM_SWEEP_CRON },
    { queue: QUEUES.payoutBatch, cron: env.PAYOUT_BATCH_CRON },
    { queue: QUEUES.payoutSchedule, cron: env.PAYOUT_SCHEDULE_CRON },
    { queue: QUEUES.payoutSync, cron: env.PAYOUT_SYNC_CRON },
    { queue: QUEUES.appleIapSync, cron: env.APPLE_IAP_SYNC_CRON },
    { queue: QUEUES.googlePlaySync, cron: env.GOOGLE_PLAY_SYNC_CRON },
    { queue: QUEUES.exchangeRates, cron: env.EXCHANGE_RATES_CRON },
    { queue: QUEUES.storeInfoSync, cron: env.STORE_INFO_SYNC_CRON },
    { queue: QUEUES.networkSync, cron: network ? env.NETWORK_SYNC_CRON : "" },
    { queue: QUEUES.networkReport, cron: network ? env.NETWORK_REPORT_CRON : "" },
  ];
}
