import { z } from "zod";

const optional = z
  .string()
  .trim()
  .transform((value) => (value === "" ? undefined : value))
  .optional();

const cron = (fallback: string) =>
  z
    .string()
    .trim()
    .default(fallback)
    .refine((value) => value === "" || value.split(/\s+/).length === 5, "must be a 5-field cron");

export const workerEnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  /** Same secret as the app: outbound webhook secrets are derived from it. */
  AUTH_SECRET: z.string().min(32),
  /** Owner's restricted key, for reads during Stripe event processing. */
  STRIPE_API_KEY: optional,
  /** How many jobs of one queue run at the same time in this process. */
  WORKER_CONCURRENCY: z.coerce.number().int().positive().max(64).default(4),
  /** Approve pending commissions whose hold period has elapsed. UTC cron. */
  APPROVE_CRON: cron("*/15 * * * *"),
  /** Send due outbound webhooks (retries included). */
  WEBHOOK_DELIVERY_CRON: cron("* * * * *"),
  MAINTENANCE_CRON: cron("*/10 * * * *"),
  /** Archive programs past their end date. */
  PROGRAM_SWEEP_CRON: cron("*/5 * * * *"),
  /** Create a payout batch automatically, e.g. "0 9 1 * *". Empty = only from the admin UI. */
  PAYOUT_BATCH_CRON: cron(""),
  /** Checks daily whether today is the payout day chosen in Settings. */
  PAYOUT_SCHEDULE_CRON: cron("0 6 * * *"),
  /** Optional betterrewards.network connection (empty NETWORK_PRIVATE_KEY = off). */
  APP_URL: optional,
  NETWORK_URL: optional,
  NETWORK_PRIVATE_KEY: optional,
  NETWORK_PREVIOUS_PRIVATE_KEY: optional,
  /** Notification emails (same values as the app). Without SMTP_HOST they are skipped. */
  SMTP_HOST: optional,
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(587),
  SMTP_SECURE: z
    .enum(["true", "false", ""])
    .optional()
    .transform((value) => (value === "" || value === undefined ? undefined : value === "true")),
  SMTP_USER: optional,
  SMTP_PASSWORD: optional,
  EMAIL_FROM: optional,
  /** Network sync (listings, applications, decisions) and the daily report. */
  NETWORK_SYNC_CRON: cron("*/2 * * * *"),
  NETWORK_REPORT_CRON: cron("20 0 * * *"),
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export function parseWorkerEnv(source: Record<string, string | undefined>): WorkerEnv {
  const result = workerEnvSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid worker configuration:\n${issues}`);
  }
  return result.data;
}
