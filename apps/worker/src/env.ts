import { scheduleEnvShape } from "@betterrewards/app/jobs";
import { createResendMailer, createSmtpMailer, type Mailer } from "@betterrewards/app/mailer";
import { providerEnvShape } from "@betterrewards/app/provider-env";
import { tenantIdSchema } from "@betterrewards/app/tenant";
import { z } from "zod";

const optional = z
  .string()
  .trim()
  .transform((value) => (value === "" ? undefined : value))
  .optional();

export const workerEnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  /** Same value as the app: which tenant of a shared database to work for. */
  TENANT_ID: tenantIdSchema,
  /** Same secret as the app: outbound webhook secrets are derived from it. */
  AUTH_SECRET: z.string().min(32),
  /** Billing & payout provider credentials + PREVIOUS_AUTH_SECRET, shared with apps/app. */
  ...providerEnvShape,
  /** How many jobs of one queue run at the same time in this process. */
  WORKER_CONCURRENCY: z.coerce.number().int().positive().max(64).default(4),
  /**
   * "worker" (default: poll pg-boss queues continuously) or "inline" (jobs run inside the app
   * container so serverless Postgres such as Neon can auto-suspend; the worker stays idle).
   */
  JOBS_MODE: z
    .enum(["worker", "inline", ""])
    .optional()
    .transform((value) => (value === "inline" ? "inline" : "worker")),
  /** The app's public address, for links in notification emails. */
  APP_URL: optional,
  /** Same value as the app: partners' short links in notification emails. */
  TRACKING_DOMAIN: optional,
  /** Same value as the app: webhooks may go to http and private addresses. */
  ALLOW_PRIVATE_WEBHOOK_URLS: z
    .enum(["true", "false", ""])
    .optional()
    .transform((value) => value === "true"),
  /** Same value as the app: false hides "Powered by" in notification emails. */
  POWERED_BY: z
    .enum(["true", "false", ""])
    .optional()
    .transform((value) => value !== "false"),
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

/** Notification emails; null (skipped) when the worker has no way to send them. */
export function workerMailer(env: WorkerEnv): Mailer | null {
  if (!env.EMAIL_FROM) return null;
  if (env.EMAIL_TRANSPORT === "resend") {
    return env.RESEND_API_KEY ? createResendMailer(env.RESEND_API_KEY, env.EMAIL_FROM) : null;
  }
  if (env.EMAIL_TRANSPORT === "cloudflare") {
    console.warn("[worker] EMAIL_TRANSPORT=cloudflare only works on Cloudflare; emails skipped");
    return null;
  }
  return env.SMTP_HOST
    ? createSmtpMailer({
        SMTP_HOST: env.SMTP_HOST,
        SMTP_PORT: env.SMTP_PORT,
        SMTP_SECURE: env.SMTP_SECURE ?? env.SMTP_PORT === 465,
        SMTP_USER: env.SMTP_USER,
        SMTP_PASSWORD: env.SMTP_PASSWORD,
        EMAIL_FROM: env.EMAIL_FROM,
      })
    : null;
}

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
