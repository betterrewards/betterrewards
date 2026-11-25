import { createServerFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import { currentUser } from "../auth/session.server";
import { getContext } from "../context";
import { unsealSecret } from "../crypto";
import { getBranding } from "../services/branding";
import { hasOwner } from "../services/owner";

const LOGIN_HINT_COOKIE = "br_login_hint";
const LOGIN_HINT_PURPOSE = "betterrewards:login-hint";

/** For route guards: who is signed in (no data beyond what the UI shows). */
export const getViewer = createServerFn({ method: "GET" }).handler(async () => currentUser());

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
    // Before create-owner has run, nobody can reach the admin UI; the page says how to fix it.
    ownerMissing: !(await hasOwner(db)),
    appHost: new URL(env.APP_URL).host,
    hintEmail,
  };
});
