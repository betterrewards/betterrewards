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
  /** Create a payout batch automatically, e.g. "0 9 1 * *". Empty = only from the admin UI. */
  PAYOUT_BATCH_CRON: cron(""),
  PAYOUT_ADAPTER: z.enum(["manual", "webhook"]).default("manual"),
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
