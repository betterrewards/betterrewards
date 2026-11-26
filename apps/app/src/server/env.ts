import { z } from "zod";
import { currentScope } from "./runtime";

// Every secret and deployment setting comes from the environment (never from the database).
// Parsed once per process (in Docker) or per Worker isolate (on Cloudflare, from its bindings);
// invalid configuration fails fast.

const optionalString = z
  .string()
  .trim()
  .transform((value) => (value === "" ? undefined : value))
  .optional();

/** "true" | "false"; empty (as docker compose passes unset values) counts as unset. */
const booleanString = z
  .enum(["true", "false", ""])
  .optional()
  .transform((value) => (value === "" || value === undefined ? undefined : value === "true"));

const hostname = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9.-]+(:\d+)?$/, "must be a bare hostname (optionally with :port), no scheme");

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    /** Public origin of the dashboard, partner portal and API, e.g. https://rewards.example.com */
    APP_URL: z.url(),
    /** Optional short-link host served by the same app, e.g. go.example.com */
    TRACKING_DOMAIN: hostname.optional().or(z.literal("").transform(() => undefined)),
    DATABASE_URL: z.string().min(1),
    /** Signs sessions and derived tokens. At least 32 characters. */
    AUTH_SECRET: z.string().min(32),
    /**
     * Previous AUTH_SECRET kept temporarily during secret rotation so stored encrypted
     * credentials (Stripe keys, partner payee details, OAuth network keys) remain readable.
     */
    PREVIOUS_AUTH_SECRET: z
      .string()
      .trim()
      .min(32)
      .optional()
      .or(z.literal("").transform(() => undefined)),
    /**
     * One-click deploys, where nobody can run `create-owner`: the first person to sign in with
     * this address becomes the owner, as long as the instance has none.
     */
    OWNER_EMAIL: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.email())
      .optional()
      .or(z.literal("").transform(() => undefined)),
    /** Owner's own Stripe restricted key (rk_...). Optional so the app can boot before setup. */
    STRIPE_API_KEY: optionalString,
    /** Signing secret of the owner's webhook endpoint (whsec_...). */
    STRIPE_WEBHOOK_SECRET: optionalString,
    /** Optional PayPal Payouts API credentials (override database config when set). */
    PAYPAL_CLIENT_ID: optionalString,
    PAYPAL_CLIENT_SECRET: optionalString,
    PAYPAL_WEBHOOK_ID: optionalString,
    PAYPAL_MODE: z
      .enum(["sandbox", "live", ""])
      .optional()
      .transform((v) => (v ? v : undefined)),
    /** Optional Wise Business API credentials (override database config when set). */
    WISE_API_TOKEN: optionalString,
    WISE_PROFILE_ID: optionalString,
    WISE_SCA_PRIVATE_KEY: optionalString,
    WISE_SOURCE_CURRENCY: optionalString,
    WISE_MODE: z
      .enum(["sandbox", "live", ""])
      .optional()
      .transform((v) => (v ? v : undefined)),
    GOOGLE_CLIENT_ID: optionalString,
    GOOGLE_CLIENT_SECRET: optionalString,
    /**
     * How mail is sent (sign-in is by magic link, so mail is required): "smtp" (default),
     * "resend" (RESEND_API_KEY) or "cloudflare" (the EMAIL binding of a Cloudflare deployment).
     * Unset with only RESEND_API_KEY given: "resend" (see parseEnv).
     */
    EMAIL_TRANSPORT: z
      .enum(["smtp", "resend", "cloudflare", ""])
      .optional()
      .transform((value) => (value ? value : "smtp")),
    SMTP_HOST: optionalString,
    SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(587),
    /** Implicit TLS (usually port 465). Defaults to true only for port 465; 587 uses STARTTLS. */
    SMTP_SECURE: booleanString,
    SMTP_USER: optionalString,
    SMTP_PASSWORD: optionalString,
    /** API key for EMAIL_TRANSPORT=resend. */
    RESEND_API_KEY: optionalString,
    /** Sender, e.g. "Rewards <rewards@example.com>". */
    EMAIL_FROM: z.string().trim().min(3),
    /**
     * Optional override for betterrewards.network (local dev and tests). Defaults to
     * https://app.betterrewards.network whenever NETWORK_PRIVATE_KEY is set.
     */
    NETWORK_URL: z
      .url()
      .optional()
      .or(z.literal("").transform(() => undefined)),
    /**
     * Optional connection to betterrewards.network (empty = off, default). This instance's
     * Ed25519 key (PKCS#8, base64url). Generate with `node worker/index.mjs create-network-key`.
     * Never stored in the database.
     */
    NETWORK_PRIVATE_KEY: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{40,}$/, "PKCS#8 key, base64url")
      .optional()
      .or(z.literal("").transform(() => undefined)),
    /**
     * During a key rotation: the old NETWORK_PRIVATE_KEY, so the instance keeps working until
     * the owner clicks Rotate in Admin → Network. Remove it afterwards.
     */
    NETWORK_PREVIOUS_PRIVATE_KEY: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{40,}$/, "PKCS#8 key, base64url")
      .optional()
      .or(z.literal("").transform(() => undefined)),
    /**
     * Where client IPs come from: "true" trusts X-Forwarded-For (only behind your own reverse
     * proxy, e.g. the bundled Caddy), "cloudflare" CF-Connecting-IP, "vercel"
     * X-Vercel-Forwarded-For. The platform's value is the default on Cloudflare and Vercel.
     */
    TRUST_PROXY: z
      .enum(["true", "false", "cloudflare", "vercel", ""])
      .optional()
      .transform((value): TrustProxy =>
        value === "cloudflare" || value === "vercel" ? value : value === "true",
      ),
    /**
     * Number of trusted reverse proxies appending to X-Forwarded-For when TRUST_PROXY=true
     * (default 1 = rightmost entry appended by your edge proxy, ignoring client-spoofed values).
     */
    TRUST_PROXY_HOPS: z
      .union([z.literal(""), z.coerce.number().int().min(1).max(10)])
      .optional()
      .transform((value) => (value === "" || value === undefined ? 1 : value)),
    /**
     * Serverless deployments (Vercel): the secret a scheduler sends as "Authorization: Bearer
     * …" to /api/cron/tick, which runs background jobs. Unset = the endpoint is off.
     */
    CRON_SECRET: z
      .string()
      .trim()
      .min(16, "use at least 16 random characters")
      .optional()
      .or(z.literal("").transform(() => undefined)),
  })
  .refine((env) => env.EMAIL_TRANSPORT !== "smtp" || env.SMTP_HOST !== undefined, {
    message: "required for EMAIL_TRANSPORT=smtp (sign-in is by email magic link)",
    path: ["SMTP_HOST"],
  })
  .refine((env) => env.EMAIL_TRANSPORT !== "resend" || env.RESEND_API_KEY !== undefined, {
    message: "required for EMAIL_TRANSPORT=resend",
    path: ["RESEND_API_KEY"],
  })
  .refine((env) => (env.SMTP_USER === undefined) === (env.SMTP_PASSWORD === undefined), {
    message: "set both SMTP_USER and SMTP_PASSWORD, or neither",
    path: ["SMTP_PASSWORD"],
  })
  .transform(({ SMTP_SECURE, ...env }) => ({
    ...env,
    SMTP_SECURE: SMTP_SECURE ?? env.SMTP_PORT === 465,
  }));

export type Env = z.infer<typeof envSchema>;

/**
 * false: the socket address; true: X-Forwarded-For; "cloudflare": CF-Connecting-IP;
 * "vercel": X-Vercel-Forwarded-For.
 */
export type TrustProxy = boolean | "cloudflare" | "vercel";

/**
 * Defaults that depend on where the app runs. Vercel sets VERCEL=1 and the project's production
 * domain (its custom domain once one is added, else <project>.vercel.app).
 */
export function withPlatformDefaults(
  source: Record<string, string | undefined>,
): Record<string, string | undefined> {
  if (source.VERCEL !== "1") return source;
  const domain = source.VERCEL_PROJECT_PRODUCTION_URL;
  return {
    ...source,
    TRUST_PROXY: source.TRUST_PROXY || "vercel",
    APP_URL: source.APP_URL || (domain ? `https://${domain}` : undefined),
  };
}

/** EMAIL_TRANSPORT left empty: Resend when only its key is given (one-click deploys), else SMTP. */
function withEmailTransport(
  source: Record<string, string | undefined>,
): Record<string, string | undefined> {
  if (source.EMAIL_TRANSPORT?.trim()) return source;
  const resendOnly = Boolean(source.RESEND_API_KEY?.trim()) && !source.SMTP_HOST?.trim();
  return resendOnly ? { ...source, EMAIL_TRANSPORT: "resend" } : source;
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(withEmailTransport(source));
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
  const scope = currentScope();
  if (scope) return scope.env;
  cached ??= parseEnv(withPlatformDefaults(process.env));
  return cached;
}
