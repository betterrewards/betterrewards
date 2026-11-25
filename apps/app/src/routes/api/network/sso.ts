import { createFileRoute } from "@tanstack/react-router";
import { getRequestIP } from "@tanstack/react-start/server";
import { issueSessionCookie } from "~/server/auth/auth";
import { getContext } from "~/server/context";
import { BodyTooLargeError, clientIp, readBodyBytes, tooManyRequests } from "~/server/http";
import { consumeRateLimit, RATE_LIMITS } from "~/server/rate-limit";
import { ServiceError } from "~/server/services/errors";
import { completePartnerSso, resolveNetworkConfig } from "~/server/services/network";

const MAX_SSO_BODY_BYTES = 64 * 1024;

// One-click partner SSO from betterrewards.network (cross-origin HTML form POST; never in URL).
// Authenticates via Network Ed25519 signature + single-use jti; strictly blocks owner/admin SSO.
export const Route = createFileRoute("/api/network/sso")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const ctx = getContext();
        const ip = clientIp(request, ctx.env.TRUST_PROXY, getRequestIP(), ctx.env.TRUST_PROXY_HOPS);
        const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.networkSso, ip);
        if (!limit.allowed) return tooManyRequests(limit);

        let rawBody: Uint8Array<ArrayBuffer>;
        try {
          rawBody = await readBodyBytes(request, MAX_SSO_BODY_BYTES);
        } catch (error) {
          if (error instanceof BodyTooLargeError) {
            return new Response("Payload too large", {
              status: 413,
              headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
            });
          }
          return new Response("Invalid body", {
            status: 400,
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
          });
        }

        let assertion = "";
        const contentType = request.headers.get("content-type") ?? "";
        if (
          contentType.includes("application/x-www-form-urlencoded") ||
          contentType.includes("multipart/form-data")
        ) {
          try {
            const form = await new Response(rawBody, {
              headers: { "content-type": contentType },
            }).formData();
            const value = form.get("assertion");
            assertion = typeof value === "string" ? value : "";
          } catch {
            assertion = "";
          }
        } else {
          try {
            const json: unknown = JSON.parse(new TextDecoder().decode(rawBody));
            assertion =
              typeof json === "object" &&
              json !== null &&
              "assertion" in json &&
              typeof json.assertion === "string"
                ? json.assertion
                : "";
          } catch {
            assertion = "";
          }
        }

        try {
          const config = await resolveNetworkConfig(ctx.db, ctx.env);
          const { userId, programId } = await completePartnerSso(ctx.db, config, { assertion });
          const cookie = await issueSessionCookie(ctx.auth, userId);
          const target = new URL("/portal", ctx.env.APP_URL);
          if (programId) target.searchParams.set("program", programId);
          return new Response(null, {
            status: 303,
            headers: {
              location: target.toString(),
              "set-cookie": cookie,
              "cache-control": "no-store",
            },
          });
        } catch (error) {
          if (error instanceof ServiceError && error.code === "staff_sso_forbidden") {
            const login = new URL("/login", ctx.env.APP_URL);
            return new Response(null, {
              status: 303,
              headers: { location: login.toString(), "cache-control": "no-store" },
            });
          }
          const status = error instanceof ServiceError ? error.status : 400;
          const message = error instanceof ServiceError ? error.message : "SSO failed; try again.";
          return new Response(message, {
            status,
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
          });
        }
      },
    },
  },
});
