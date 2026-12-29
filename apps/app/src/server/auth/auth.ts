import { readLocale } from "../../i18n/locale.server";
import { createHash, createHmac } from "node:crypto";
import { createId } from "@betterrewards/core";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { magicLink } from "better-auth/plugins/magic-link";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/index";
import {
  accounts,
  authRateLimits,
  partners,
  sessions,
  users,
  verifications,
} from "../db/schema/index";
import { brandEmail } from "../email/brand";
import type { Mailer } from "../email/mailer";
import { magicLinkEmail } from "../email/templates";
import type { Env } from "../env";
import { consumeRateLimit, RATE_LIMITS } from "../rate-limit";
import { copyProviderProfile } from "./provider-profile";
import { getBranding } from "../services/branding";
import { claimOwnerFromEnv } from "../services/owner";

export const MAGIC_LINK_EXPIRES_IN_SECONDS = 10 * 60;

/** Rate-limit key for an email address: a hash, so the counters table holds no addresses. */
export function recipientKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32);
}

/** Set by the auth route from the socket (or trusted proxy) address; never from the client. */
export const CLIENT_IP_HEADER = "x-betterrewards-client-ip";

const ID_PREFIX: Record<string, string> = {
  user: "usr",
  session: "ses",
  account: "acc",
  verification: "ver",
  rateLimit: "rl",
};

/** The provider id of the OIDC_* sign-in: /api/auth/callback/oidc is its redirect URI. */
export const OIDC_PROVIDER_ID = "oidc";

/**
 * Whether a session may start. The OIDC provider signs in partners only, unless OIDC_ALLOW_STAFF:
 * whoever runs that provider (a partner directory, say) must not be able to sign in as the
 * owner or an admin by asserting their email.
 */
export async function allowSessionStart(
  db: Database,
  env: Pick<Env, "OIDC_ALLOW_STAFF">,
  userId: string,
  providerId: string | undefined,
): Promise<boolean> {
  if (providerId !== OIDC_PROVIDER_ID || env.OIDC_ALLOW_STAFF) return true;
  return (await findUserRole(db, userId)) === "partner";
}

/**
 * Sign-in: email magic link (always, delivered over SMTP), Google and an OpenID Connect
 * provider (each when configured); with OIDC_ONLY, that provider alone.
 * There are no passwords. Every new account is a partner account: the owner is set from the shell
 * (`create-owner`, which pre-creates the account) or, on one-click deploys, by signing in as
 * OWNER_EMAIL; admins are added by the owner.
 */
export function createAuth(input: { db: Database; env: Env; mailer: Mailer }) {
  const { db, env, mailer } = input;
  return betterAuth({
    appName: "betterrewards",
    baseURL: env.APP_URL,
    basePath: "/api/auth",
    secret: env.AUTH_SECRET,
    trustedOrigins: [env.APP_URL],
    telemetry: { enabled: false },
    database: drizzleAdapter(db, {
      provider: "pg",
      usePlural: true,
      schema: { users, sessions, accounts, verifications, rateLimits: authRateLimits },
    }),
    session: {
      expiresIn: 7 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
      // See services/second-factor.ts.
      additionalFields: {
        secondFactorAt: { type: "date", required: false, input: false },
        confirmedAt: { type: "date", required: false, input: false },
      },
    },
    emailAndPassword: { enabled: false },
    socialProviders:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && !env.OIDC_ONLY
        ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
        : {},
    // The OIDC provider links to an existing account only by an email it says it verified. The
    // account's own address must be verified too, or someone else may have made the account. With
    // OIDC_ONLY nobody else can (see user.create below), and an admin the owner added by email
    // has no other way to verify it.
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: ["google"],
        requireLocalEmailVerified: !env.OIDC_ONLY,
      },
    },
    user: {
      additionalFields: {
        role: { type: "string", required: false, defaultValue: "partner", input: false },
        // The language they last used the app in (emails follow it); read with the session so a
        // page load writes it only when it changed.
        locale: { type: "string", required: false, input: false },
        // Read with the session too: the portal's onboarding check needs nothing else of the row.
        onboardingCompletedAt: { type: "date", required: false, input: false },
        secondFactorEnabled: {
          type: "boolean",
          required: false,
          defaultValue: false,
          input: false,
        },
      },
    },
    rateLimit: { enabled: true, storage: "database", window: 60, max: 30 },
    advanced: {
      database: { generateId: ({ model }) => createId(ID_PREFIX[model] ?? model.slice(0, 3)) },
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    databaseHooks: {
      account: {
        create: { after: (account) => copyProviderProfile(db, account) },
        update: { after: (account) => copyProviderProfile(db, account) },
      },
      session: {
        create: {
          // One-click deploys: OWNER_EMAIL's first sign-in makes them the owner (if none yet).
          before: async (session, ctx) => {
            const providerId = ctx?.path.startsWith("/callback/")
              ? (ctx.params as { id?: string } | undefined)?.id
              : undefined;
            if (!(await allowSessionStart(db, env, session.userId, providerId))) {
              // Back to the sign-in page, which says to use the email link, not a bare 403.
              throw ctx?.redirect
                ? ctx.redirect(`${env.APP_URL}/login?error=sso`)
                : new APIError("FORBIDDEN", {
                    message: "Team members sign in with their email link here.",
                  });
            }
            if (env.OWNER_EMAIL) await claimOwnerFromEnv(db, session.userId, env.OWNER_EMAIL);
            // The OIDC provider signs a browser in without asking anything while it is signed in
            // there, so that alone does not prove who sits at it.
            return {
              data: { confirmedAt: providerId === OIDC_PROVIDER_ID ? null : new Date() },
            };
          },
        },
      },
      user: {
        create: {
          before: async (user, ctx) => {
            // An unproven address here would later be linked to whoever proves it.
            if (env.OIDC_ONLY && !user.emailVerified) {
              throw ctx?.redirect
                ? ctx.redirect(`${env.APP_URL}/login?error=sso`)
                : new APIError("FORBIDDEN", { message: "This email address is not verified." });
            }
            return {
              data: {
                ...user,
                email: user.email.toLowerCase(),
                role: "partner",
                // Known from the start, so the first email already speaks their language.
                locale: requestLocale(),
              },
            };
          },
          // A partner the owner added by email gets linked to the account on first sign-in.
          after: async (user) => {
            await db
              .update(partners)
              .set({ userId: user.id })
              .where(
                and(
                  isNull(partners.userId),
                  sql`lower(${partners.email}) = ${user.email.toLowerCase()}`,
                ),
              );
          },
        },
      },
    },
    plugins: [
      ...(env.OIDC_ISSUER && env.OIDC_CLIENT_ID && env.OIDC_CLIENT_SECRET
        ? [
            genericOAuth({
              config: [
                {
                  providerId: OIDC_PROVIDER_ID,
                  name: env.OIDC_LABEL ?? "OpenID Connect",
                  discoveryUrl: `${env.OIDC_ISSUER.replace(/\/+$/, "")}/.well-known/openid-configuration`,
                  requireIdTokenVerification: true,
                  clientId: env.OIDC_CLIENT_ID,
                  clientSecret: env.OIDC_CLIENT_SECRET,
                  scopes: ["openid", "email", "profile"],
                  pkce: true,
                },
              ],
            }),
          ]
        : []),
      magicLink({
        expiresIn: MAGIC_LINK_EXPIRES_IN_SECONDS,
        sendMagicLink: async ({ email, url }) => {
          if (env.OIDC_ONLY) {
            throw new APIError("FORBIDDEN", { message: "Email sign-in is turned off here." });
          }
          // Per recipient, on top of better-auth's per-IP limit: a caller switching IPs still
          // cannot flood one inbox (or burn the sender's reputation and quota).
          const limit = await consumeRateLimit(db, RATE_LIMITS.magicLinkEmail, recipientKey(email));
          if (!limit.allowed) {
            throw new APIError("TOO_MANY_REQUESTS", {
              message: "Too many sign-in links were sent to this address. Try again later.",
            });
          }
          const brand = await getBranding(db);
          await mailer.send(
            brandEmail(
              magicLinkEmail({
                to: email,
                url,
                expiresInMinutes: MAGIC_LINK_EXPIRES_IN_SECONDS / 60,
                brandName: brand.name,
                locale: requestLocale(),
              }),
              { ...brand, poweredBy: env.POWERED_BY },
            ),
          );
        },
      }),
      // Must be last: lets server functions set the session cookie.
      tanstackStartCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

/** The sign-in email speaks the language of the page it was asked from. */
function requestLocale(): "en" | "zh" {
  try {
    return readLocale();
  } catch {
    // Outside a request (tests, scripts): English.
    return "en";
  }
}

export type Role = "owner" | "admin" | "partner";

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  /** Their photo at the provider they sign in with. */
  image: string | null;
  role: Role;
};

export async function findUserRole(db: Database, userId: string): Promise<Role | null> {
  const [row] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
  return row?.role ?? null;
}

/**
 * Issues a genuine Better-Auth signed session cookie for `userId` (tests sign in this way).
 * Mirrors Better-Auth's `setSessionCookie` signing format so `auth.api.getSession` accepts it.
 */
export async function issueSessionCookie(auth: Auth, userId: string): Promise<string> {
  const authCtx = await auth.$context;
  const session = await authCtx.internalAdapter.createSession(userId);
  const { name, attributes } = authCtx.authCookies.sessionToken;
  const sig = createHmac("sha256", authCtx.secret).update(session.token).digest("base64");
  const signed = `${encodeURIComponent(session.token)}.${encodeURIComponent(sig)}`;
  const parts = [`${name}=${signed}`];
  const maxAge = authCtx.sessionConfig.expiresIn;
  if (typeof maxAge === "number") parts.push(`Max-Age=${maxAge}`);
  parts.push(`Path=${attributes.path ?? "/"}`);
  if (attributes.httpOnly !== false) parts.push("HttpOnly");
  if (attributes.secure) parts.push("Secure");
  const sameSite = attributes.sameSite ?? "lax";
  if (typeof sameSite === "string") {
    parts.push(`SameSite=${sameSite.charAt(0).toUpperCase()}${sameSite.slice(1)}`);
  }
  return parts.join("; ");
}
