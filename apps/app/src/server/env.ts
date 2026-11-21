import { z } from "zod";

// Every secret and deployment setting comes from the environment (never from the database).
// Parsed once per process; invalid configuration fails fast at startup.

const optionalString = z
  .string()
  .trim()
  .transform((value) => (value === "" ? undefined : value))
  .optional();

const hostname = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9.-]+(:\d+)?$/, "must be a bare hostname (optionally with :port), no scheme");

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** Public origin of the dashboard, partner portal and API, e.g. https://rewards.example.com */
  APP_URL: z.url(),
  /** Optional short-link host served by the same app, e.g. go.example.com */
  TRACKING_DOMAIN: hostname.optional().or(z.literal("").transform(() => undefined)),
  DATABASE_URL: z.string().min(1),
  /** Signs sessions and derived tokens. At least 32 characters. */
  AUTH_SECRET: z.string().min(32),
  /** Owner's own Stripe restricted key (rk_...). Optional so the app can boot before setup. */
  STRIPE_API_KEY: optionalString,
  /** Signing secret of the owner's webhook endpoint (whsec_...). */
  STRIPE_WEBHOOK_SECRET: optionalString,
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalString,
  /** smtp(s)://user:pass@host:port, used for email sign-in. */
  SMTP_URL: optionalString,
  EMAIL_FROM: optionalString,
  /** Optional network integration. Empty = off (default). */
  NETWORK_URL: optionalString,
  /** Trust X-Forwarded-For for client IPs (only behind your own reverse proxy). */
  TRUST_PROXY: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
});

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}

let cached: Env | undefined;

export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
