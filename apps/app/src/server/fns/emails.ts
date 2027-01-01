import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getContext } from "../context";
import { readStopLink, stopStartEmails } from "../services/start-emails";

// The page behind "Stop them" in the start emails. The link is the permission: no sign-in.

export const stopLinkSchema = z.object({ p: z.string().max(64), t: z.string().max(128) });

const secrets = () => {
  const { env } = getContext();
  return [env.AUTH_SECRET, env.PREVIOUS_AUTH_SECRET];
};

export const readStopLinkFn = createServerFn({ method: "GET" })
  .validator(stopLinkSchema)
  .handler(({ data }) => readStopLink(getContext().db, secrets(), data));

export const stopStartEmailsFn = createServerFn({ method: "POST" })
  .validator(stopLinkSchema)
  .handler(async ({ data }) => ({
    stopped: await stopStartEmails(getContext().db, secrets(), data),
  }));
