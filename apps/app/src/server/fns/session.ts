import { createServerFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import type { SessionUser } from "../auth/auth";
import { currentAccount, currentUser, storedUserLocale } from "../auth/session.server";
import { getContext } from "../context";
import { unsealSecret } from "../crypto";
import { oidcLabel } from "../env";
import { getBranding } from "../services/branding";
import { hasOwner } from "../services/owner";
import { readLocale } from "../../i18n/locale.server";
import { rememberUserLocale } from "../services/account";
import { adminShell, partnerShell } from "../services/shell";

const LOGIN_HINT_COOKIE = "br_login_hint";
const LOGIN_HINT_PURPOSE = "betterrewards:login-hint";

/** For route guards: who is signed in (no data beyond what the UI shows). */
export const getViewer = createServerFn({ method: "GET" }).handler(() =>
  withViewer(async (user) => user),
);

/**
 * `read` for the signed-in user (or null), while noting the language they use the app in: emails
 * follow it (see notifications).
 */
async function withViewer<T>(read: (user: SessionUser | null) => Promise<T>): Promise<T> {
  const user = await currentUser();
  const [result] = await Promise.all([read(user), user ? rememberLocale(user) : undefined]);
  return result;
}

async function rememberLocale(user: SessionUser) {
  const locale = readLocale();
  // The session read the stored one: most page loads have nothing to write.
  if ((await storedUserLocale()) === locale) return;
  await rememberUserLocale(getContext().db, user.id, locale);
}

/** For the admin layout, on entering it: who may stay, and the sidebar (services/shell.ts). */
export const getAdminShell = createServerFn({ method: "GET" }).handler(() => {
  const { db, env } = getContext();
  return withViewer((user) => adminShell(db, env, user));
});

/** For the portal layout, on entering it: who may stay, and the sidebar (services/shell.ts). */
export const getPartnerShell = createServerFn({ method: "GET" }).handler(() => {
  const { db, env } = getContext();
  const secrets = [env.AUTH_SECRET, env.PREVIOUS_AUTH_SECRET];
  return withViewer(async (user) =>
    partnerShell(db, secrets, user, (await currentAccount()) ?? undefined),
  );
});

/** The company running this instance, shown to everyone on every page. */
export const getBrand = createServerFn({ method: "GET" }).handler(async () =>
  getBranding(getContext().db),
);

/** Hosting hints from the deployment environment, safe for every page (no secrets). */
export const getHostingEnv = createServerFn({ method: "GET" }).handler(async () => {
  const { env } = getContext();
  return {
    poweredBy: env.POWERED_BY,
    customFavicon: env.CUSTOM_FAVICON,
    manageUrl: env.HOSTING_MANAGE_URL ?? null,
    /** Someone else runs the server: advice about variables and deploys would be of no use. */
    managed: env.HOSTING_MANAGE_URL !== undefined,
    notice: env.HOSTING_NOTICE ?? null,
  };
});

/** The partner console used instead of the built-in portal (PARTNER_PORTAL_URL), if any. */
export const getExternalPortal = createServerFn({ method: "GET" }).handler(async () => {
  const { env } = getContext();
  return env.PARTNER_PORTAL_URL ? { url: env.PARTNER_PORTAL_URL, appUrl: env.APP_URL } : null;
});

/** What the login page offers. Google appears only when its keys are configured. */
export const getLoginOptions = createServerFn({ method: "GET" }).handler(async () => {
  const { env, db } = getContext();
  const rawHint = getCookie(LOGIN_HINT_COOKIE);
  const hintEmail = rawHint
    ? unsealSecret([env.AUTH_SECRET, env.PREVIOUS_AUTH_SECRET], LOGIN_HINT_PURPOSE, rawHint)
    : null;
  return {
    google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) && !env.OIDC_ONLY,
    /** The OIDC_* sign-in's button label, when one is configured. */
    oidc: oidcLabel(env),
    /** That sign-in is the only one: the page goes straight to it. */
    oidcOnly: env.OIDC_ONLY,
    // Until there is an owner, nobody can reach the admin UI; the page says how to fix it. With
    // OWNER_EMAIL set (one-click deploys) that is signing in, not a server command.
    owner: (await hasOwner(db))
      ? ("present" as const)
      : env.OWNER_EMAIL
        ? ("claimable" as const)
        : ("missing" as const),
    appHost: new URL(env.APP_URL).host,
    /** Partners use a console of their own elsewhere: those who sign in here run the program. */
    teamOnly: Boolean(env.PARTNER_PORTAL_URL),
    hintEmail,
  };
});
