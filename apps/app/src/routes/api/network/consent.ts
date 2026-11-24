import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { getContext, getStripe } from "~/server/context";
import { QUEUES } from "~/server/queue";
import { clientIp, tooManyRequests } from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";
import { ServiceError } from "~/server/services/errors";
import {
  CONSENT_STATE_COOKIE,
  completeConsent,
  resolveNetworkConfig,
} from "~/server/services/network";

function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

// Step 2: the network sends the partner back with a signed assertion (email, display name).
// After verification the partner exists here and signs in with that email.
export const Route = createFileRoute("/api/network/consent")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP());
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.networkConsent, ip);
        if (!limit.allowed) return tooManyRequests(limit);
        const assertion = new URL(request.url).searchParams.get("assertion") ?? "";
        const clear = `${CONSENT_STATE_COOKIE}=; Path=/api/network; HttpOnly; SameSite=Lax; Max-Age=0`;
        try {
          const config = await resolveNetworkConfig(ctx.db, ctx.env);
          const { email, created, programId } = await completeConsent(
            ctx.db,
            (await getStripe()).account,
            config,
            {
              assertion,
              state: readCookie(request, CONSENT_STATE_COOKIE),
            },
          );
          for (const partnerId of created) {
            await ctx.jobs.send(
              QUEUES.notification,
              { type: "partner_approved", partnerId },
              { singletonKey: `approved:${partnerId}` },
            );
          }
          const login = new URL("/login", ctx.env.APP_URL);
          login.searchParams.set("email", email);
          login.searchParams.set("linked", "1");
          if (programId) login.searchParams.set("next", `/portal?program=${programId}`);
          return new Response(null, {
            status: 302,
            headers: {
              location: login.toString(),
              "set-cookie": clear,
              "cache-control": "no-store",
            },
          });
        } catch (error) {
          const message =
            error instanceof ServiceError ? error.message : "Something went wrong; try again.";
          if (!(error instanceof ServiceError)) console.error("[network] consent failed", error);
          return new Response(message, {
            status: 400,
            headers: { "content-type": "text/plain; charset=utf-8", "set-cookie": clear },
          });
        }
      },
    },
  },
});
