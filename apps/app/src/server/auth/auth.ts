import { createId } from "@better-rewards/core";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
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
import type { Mailer } from "../email/mailer";
import { magicLinkEmail } from "../email/templates";
import type { Env } from "../env";

export const MAGIC_LINK_EXPIRES_IN_SECONDS = 10 * 60;

/** Set by the auth route from the socket (or trusted proxy) address; never from the client. */
export const CLIENT_IP_HEADER = "x-better-rewards-client-ip";

const ID_PREFIX: Record<string, string> = {
  user: "usr",
  session: "ses",
  account: "acc",
  verification: "ver",
  rateLimit: "rl",
};

/**
 * Sign-in: email magic link (always, delivered over SMTP) and Google (when configured).
 * There are no passwords. OWNER_EMAIL becomes the owner on first sign-in; everyone else starts
 * as a partner account and only gets admin rights from the owner.
 */
export function createAuth(input: { db: Database; env: Env; mailer: Mailer }) {
  const { db, env, mailer } = input;
  return betterAuth({
    appName: "better-rewards",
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
    session: { expiresIn: 7 * 24 * 60 * 60, updateAge: 24 * 60 * 60 },
    emailAndPassword: { enabled: false },
    socialProviders:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
        : {},
    account: { accountLinking: { enabled: true, trustedProviders: ["google"] } },
    user: {
      additionalFields: {
        role: { type: "string", required: false, defaultValue: "partner", input: false },
      },
    },
    rateLimit: { enabled: true, storage: "database", window: 60, max: 30 },
    advanced: {
      database: { generateId: ({ model }) => createId(ID_PREFIX[model] ?? model.slice(0, 3)) },
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => ({
            data: {
              ...user,
              email: user.email.toLowerCase(),
              role: user.email.toLowerCase() === env.OWNER_EMAIL ? "owner" : "partner",
            },
          }),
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
      magicLink({
        expiresIn: MAGIC_LINK_EXPIRES_IN_SECONDS,
        sendMagicLink: async ({ email, url }) => {
          await mailer.send(
            magicLinkEmail({
              to: email,
              url,
              expiresInMinutes: MAGIC_LINK_EXPIRES_IN_SECONDS / 60,
            }),
          );
        },
      }),
      // Must be last: lets server functions set the session cookie.
      tanstackStartCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

export type Role = "owner" | "admin" | "partner";

export type SessionUser = { id: string; email: string; name: string; role: Role };

export async function findUserRole(db: Database, userId: string): Promise<Role | null> {
  const [row] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
  return row?.role ?? null;
}
