import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { promotionCodeIssuer } from "~/server/billing/connectors";
import { getContext } from "~/server/context";
import { sealSecret } from "~/server/crypto";
import { QUEUES } from "~/server/queue";
import { clientIp, tooManyRequests } from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";
import { ServiceError } from "~/server/services/errors";
import {
  CONSENT_STATE_COOKIE,
  completeConsent,
  resolveNetworkConfig,
} from "~/server/services/network";

export const LOGIN_HINT_COOKIE = "br_login_hint";
export const LOGIN_HINT_PURPOSE = "betterrewards:login-hint";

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
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.networkConsent, ip);
        if (!limit.allowed) return tooManyRequests(limit);
        const assertion = new URL(request.url).searchParams.get("assertion") ?? "";
        const secure = new URL(ctx.env.APP_URL).protocol === "https:" ? "; Secure" : "";
        const clear = `${CONSENT_STATE_COOKIE}=; Path=/api/network; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
        try {
          const config = await resolveNetworkConfig(ctx.db, ctx.env);
          const { email, created, programId } = await completeConsent(
            ctx.db,
            await promotionCodeIssuer(getContext()),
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
          login.searchParams.set("linked", "1");
          if (programId) login.searchParams.set("next", `/portal?program=${programId}`);
          // Carry the prefill email in a short-lived encrypted HttpOnly cookie instead of the URL
          // query string so it stays out of browser history, proxy logs and Referer headers.
          const hint = sealSecret(ctx.env.AUTH_SECRET, LOGIN_HINT_PURPOSE, email);
          const headers = new Headers({
            location: login.toString(),
            "cache-control": "no-store",
          });
          headers.append("set-cookie", clear);
          headers.append(
            "set-cookie",
            `${LOGIN_HINT_COOKIE}=${hint}; Path=/; HttpOnly; SameSite=Lax; Max-Age=300${secure}`,
          );
          return new Response(null, { status: 302, headers });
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
