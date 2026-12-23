import { z } from "zod";
import { API_SCOPES, type ApiScope, isApiScope } from "./api/scopes";
import { providerEnvShape } from "./provider-env";
import { currentScope } from "./runtime";
import { tenantIdSchema } from "./tenant-id";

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

/** Plain text a hosting provider writes: at most 300 characters, empty counts as unset. */
const shortText = z
  .string()
  .optional()
  .transform((value) => value?.trim().slice(0, 300) || undefined);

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
    TENANT_ID: tenantIdSchema,
    /** Signs sessions and derived tokens. At least 32 characters. */
    AUTH_SECRET: z.string().min(32),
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
    ...providerEnvShape,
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
     * An Admin API token given by whoever runs the instance (a hosting provider, automation),
     * next to the tokens the owner creates under Settings → API. At least 32 characters.
     */
    ADMIN_API_TOKEN: z
      .string()
      .trim()
      .min(32, "use at least 32 random characters")
      .optional()
      .or(z.literal("").transform(() => undefined)),
    /** ADMIN_API_TOKEN's scopes, comma-separated (see server/api/scopes.ts). Unset = all. */
    ADMIN_API_TOKEN_SCOPES: z
      .string()
      .optional()
      .transform((value, ctx): ApiScope[] => {
        const names = (value ?? "")
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean);
        if (names.length === 0) return [...API_SCOPES];
        const unknown = names.filter((name) => !isApiScope(name));
        if (unknown.length > 0) {
          ctx.addIssue({ code: "custom", message: `unknown scopes: ${unknown.join(", ")}` });
          return z.NEVER;
        }
        return [...new Set(names.filter(isApiScope))];
      }),
    /**
     * Sign-in with an OpenID Connect provider, next to email links and Google: its issuer URL
     * (discovery at <issuer>/.well-known/openid-configuration), client id and secret.
     */
    OIDC_ISSUER: z
      .url()
      .optional()
      .or(z.literal("").transform(() => undefined)),
    OIDC_CLIENT_ID: optionalString,
    OIDC_CLIENT_SECRET: optionalString,
    /** The provider's name on the sign-in button, e.g. "Acme". */
    OIDC_LABEL: optionalString,
    /**
     * Whether owner and admins may sign in through the OIDC provider too. Default false: only
     * partners can, so a compromised provider cannot reach the admin.
     */
    OIDC_ALLOW_STAFF: booleanString,
    /**
     * Whether the OIDC provider is the only way in: no email links, no Google, and the sign-in
     * page goes straight to it. Needs OIDC_ALLOW_STAFF, or the owner could not get in.
     */
    OIDC_ONLY: booleanString,
    /**
     * Whether webhook endpoints may be http or on private and local addresses (a service on
     * your own network, a local test setup). Default false: public https only.
     */
    ALLOW_PRIVATE_WEBHOOK_URLS: booleanString,
    /**
     * A partner console that replaces the built-in portal: /portal redirects there, with the
     * instance and the page in the query. It reads this instance through the Admin API.
     */
    PARTNER_PORTAL_URL: z
      .url()
      .optional()
      .or(z.literal("").transform(() => undefined)),
    /** A directory of other partner programs, linked from the partner portal. */
    PORTAL_DISCOVER_URL: z
      .url()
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
    /**
     * Whether pages, join pages and emails show "Powered by betterrewards.network". Hosting
     * providers turn it off on plans that hide the badge; self-hosted instances normally leave it
     * unset (true).
     */
    POWERED_BY: booleanString,
    /**
     * Whether the company's logo is also the browser tab icon. Hosting providers turn it off on
     * plans that keep the default icon; self-hosted instances normally leave it unset (true).
     */
    CUSTOM_FAVICON: booleanString,
    /**
     * Optional link to the hosting provider's console where the owner manages the plan and
     * billing, shown at the top of Settings. Hosting providers set it; self-hosted instances
     * normally do not.
     */
    HOSTING_MANAGE_URL: z
      .url()
      .optional()
      .or(z.literal("").transform(() => undefined)),
    /**
     * Optional plain-text line about the current plan and its usage, shown with HOSTING_MANAGE_URL
     * on the Settings page. At most 300 characters; staff only.
     */
    HOSTING_PLAN: shortText,
    /**
     * Optional plain-text notice shown as a banner on every admin page (for example when a plan's
     * usage limit is exceeded). At most 300 characters; hosting providers write it, self-hosted
     * instances normally do not.
     */
    HOSTING_NOTICE: shortText,
    /**
     * How background jobs run in Docker/Node: "worker" (default: a separate `worker` container
     * polls pg-boss) or "inline" (no worker container: requests work off queued jobs right after
     * responding and an hourly top-of-the-hour timer runs scheduled jobs, allowing serverless
     * Postgres such as Neon to auto-suspend when idle). Ignored on Vercel and Cloudflare.
     */
    JOBS_MODE: z
      .enum(["worker", "inline", ""])
      .optional()
      .transform((value) => (value === "inline" ? "inline" : "worker")),
  })
  .refine((env) => env.EMAIL_TRANSPORT !== "smtp" || env.SMTP_HOST !== undefined, {
    message: "required for EMAIL_TRANSPORT=smtp (sign-in is by email magic link)",
    path: ["SMTP_HOST"],
  })
  .refine((env) => env.EMAIL_TRANSPORT !== "resend" || env.RESEND_API_KEY !== undefined, {
    message: "required for EMAIL_TRANSPORT=resend",
    path: ["RESEND_API_KEY"],
  })
  .refine(
    (env) =>
      (env.OIDC_ISSUER === undefined) === (env.OIDC_CLIENT_ID === undefined) &&
      (env.OIDC_CLIENT_ID === undefined) === (env.OIDC_CLIENT_SECRET === undefined),
    {
      message: "set OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET together, or none",
      path: ["OIDC_CLIENT_SECRET"],
    },
  )
  .refine((env) => !env.OIDC_ONLY || (env.OIDC_ISSUER !== undefined && env.OIDC_ALLOW_STAFF), {
    message: "needs the other OIDC_* settings and OIDC_ALLOW_STAFF=true, or nobody could sign in",
    path: ["OIDC_ONLY"],
  })
  .refine((env) => (env.SMTP_USER === undefined) === (env.SMTP_PASSWORD === undefined), {
    message: "set both SMTP_USER and SMTP_PASSWORD, or neither",
    path: ["SMTP_PASSWORD"],
  })
  .transform(
    ({
      SMTP_SECURE,
      OIDC_ALLOW_STAFF,
      OIDC_ONLY,
      ALLOW_PRIVATE_WEBHOOK_URLS,
      POWERED_BY,
      CUSTOM_FAVICON,
      ...env
    }) => ({
      ...env,
      SMTP_SECURE: SMTP_SECURE ?? env.SMTP_PORT === 465,
      OIDC_ALLOW_STAFF: OIDC_ALLOW_STAFF ?? false,
      OIDC_ONLY: OIDC_ONLY ?? false,
      ALLOW_PRIVATE_WEBHOOK_URLS: ALLOW_PRIVATE_WEBHOOK_URLS ?? false,
      POWERED_BY: POWERED_BY ?? true,
      CUSTOM_FAVICON: CUSTOM_FAVICON ?? true,
    }),
  );

export type Env = z.infer<typeof envSchema>;

/** The name of the OIDC_* provider for its sign-in button, when one is configured. */
export const oidcLabel = (env: Pick<Env, "OIDC_ISSUER" | "OIDC_LABEL">) =>
  env.OIDC_ISSUER ? (env.OIDC_LABEL ?? "Single sign-on") : null;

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
