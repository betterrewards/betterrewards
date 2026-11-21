import { createServerFn } from "@tanstack/react-start";
import { currentUser } from "../auth/session.server";
import { getContext } from "../context";

/** For route guards: who is signed in (no data beyond what the UI shows). */
export const getViewer = createServerFn({ method: "GET" }).handler(async () => currentUser());

/** What the login page offers. Google appears only when its keys are configured. */
export const getLoginOptions = createServerFn({ method: "GET" }).handler(async () => {
  const env = getContext().env;
  return { google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) };
});
