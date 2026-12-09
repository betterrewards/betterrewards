import { createServerFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import { currentUser } from "../auth/session.server";
import { getContext } from "../context";
import { unsealSecret } from "../crypto";
import { getBranding } from "../services/branding";
import { hasOwner } from "../services/owner";
import { readLocale } from "../../i18n/locale.server";
import { rememberUserLocale } from "../services/account";

const LOGIN_HINT_COOKIE = "br_login_hint";
const LOGIN_HINT_PURPOSE = "betterrewards:login-hint";

/** For route guards: who is signed in (no data beyond what the UI shows). */
export const getViewer = createServerFn({ method: "GET" }).handler(async () => {
  const user = await currentUser();
  // Emails follow the language the person uses the app in (see notifications).
  if (user) await rememberUserLocale(getContext().db, user.id, readLocale());
  return user;
});

/** The company running this instance, shown to everyone on every page. */
export const getBrand = createServerFn({ method: "GET" }).handler(async () =>
  getBranding(getContext().db),
);

/** What the login page offers. Google appears only when its keys are configured. */
export const getLoginOptions = createServerFn({ method: "GET" }).handler(async () => {
  const { env, db } = getContext();
  const rawHint = getCookie(LOGIN_HINT_COOKIE);
  const hintEmail = rawHint
    ? unsealSecret([env.AUTH_SECRET, env.PREVIOUS_AUTH_SECRET], LOGIN_HINT_PURPOSE, rawHint)
    : null;
  return {
    google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    // Until there is an owner, nobody can reach the admin UI; the page says how to fix it. With
    // OWNER_EMAIL set (one-click deploys) that is signing in, not a server command.
    owner: (await hasOwner(db))
      ? ("present" as const)
      : env.OWNER_EMAIL
        ? ("claimable" as const)
        : ("missing" as const),
    appHost: new URL(env.APP_URL).host,
    hintEmail,
  };
});
