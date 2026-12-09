import { scheduleEnvShape } from "@betterrewards/app/jobs";
import { providerEnvShape } from "@betterrewards/app/provider-env";
import { z } from "zod";

const optional = z
  .string()
  .trim()
  .transform((value) => (value === "" ? undefined : value))
  .optional();

export const workerEnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  /** Same secret as the app: outbound webhook secrets are derived from it. */
  AUTH_SECRET: z.string().min(32),
  /** Billing & payout provider credentials + PREVIOUS_AUTH_SECRET, shared with apps/app. */
  ...providerEnvShape,
  /** How many jobs of one queue run at the same time in this process. */
  WORKER_CONCURRENCY: z.coerce.number().int().positive().max(64).default(4),
  /** Optional betterrewards.network connection (empty NETWORK_PRIVATE_KEY = off). */
  APP_URL: optional,
  NETWORK_URL: optional,
  NETWORK_PRIVATE_KEY: optional,
  NETWORK_PREVIOUS_PRIVATE_KEY: optional,
  /** UTC cron expressions for scheduled jobs (APPROVE_CRON, …), shared with Cloudflare. */
  ...scheduleEnvShape,
  /**
   * Notification emails (same values as the app): "smtp" (default) or "resend". Without
   * SMTP_HOST (smtp) or RESEND_API_KEY (resend) they are skipped.
   */
  EMAIL_TRANSPORT: z
    .enum(["smtp", "resend", "cloudflare", ""])
    .optional()
    .transform((value) => (value ? value : "smtp")),
  RESEND_API_KEY: optional,
  SMTP_HOST: optional,
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(587),
  SMTP_SECURE: z
    .enum(["true", "false", ""])
    .optional()
    .transform((value) => (value === "" || value === undefined ? undefined : value === "true")),
  SMTP_USER: optional,
  SMTP_PASSWORD: optional,
  EMAIL_FROM: optional,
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
