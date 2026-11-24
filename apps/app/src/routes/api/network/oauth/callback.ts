import { createFileRoute } from "@tanstack/react-router";
import { findUserRole } from "~/server/auth/auth";
import { getContext } from "~/server/context";
import { ServiceError } from "~/server/services/errors";
import { completeOAuthConnect, OAUTH_COOKIE } from "~/server/services/network";

function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

// Step 2 of OAuth2 one-click connection: validates state + PKCE, exchanges code, syncs immediately.
export const Route = createFileRoute("/api/network/oauth/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const ctx = getContext();
        const secure = new URL(ctx.env.APP_URL).protocol === "https:" ? "; Secure" : "";
        const clear = `${OAUTH_COOKIE}=; Path=/api/network/oauth; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
        const session = await ctx.auth.api.getSession({ headers: request.headers });
        if (!session) {
          const login = new URL("/login", ctx.env.APP_URL);
          login.searchParams.set("next", "/admin/network");
          return new Response(null, {
            status: 302,
            headers: {
              location: login.toString(),
              "set-cookie": clear,
              "cache-control": "no-store",
            },
          });
        }
        const role = await findUserRole(ctx.db, session.user.id);
        if (role !== "owner") {
          return new Response("Owner only", { status: 403, headers: { "set-cookie": clear } });
        }
        const params = new URL(request.url).searchParams;
        const errorParam = params.get("error");
        if (errorParam) {
          const target = new URL("/admin/network", ctx.env.APP_URL);
          target.searchParams.set("oauth_error", errorParam.slice(0, 120));
          return new Response(null, {
            status: 302,
            headers: {
              location: target.toString(),
              "set-cookie": clear,
              "cache-control": "no-store",
            },
          });
        }
        const code = params.get("code") ?? "";
        const state = params.get("state") ?? "";
        try {
          await completeOAuthConnect(ctx.db, ctx.env, {
            code,
            state,
            cookie: readCookie(request, OAUTH_COOKIE),
            actorUserId: session.user.id,
          });
          const target = new URL("/admin/network", ctx.env.APP_URL);
          target.searchParams.set("connected", "1");
          return new Response(null, {
            status: 302,
            headers: {
              location: target.toString(),
              "set-cookie": clear,
              "cache-control": "no-store",
            },
          });
        } catch (error) {
          const message =
            error instanceof ServiceError ? error.message : "Could not complete connection";
          if (!(error instanceof ServiceError))
            console.error("[network] oauth callback failed", error);
          const target = new URL("/admin/network", ctx.env.APP_URL);
          target.searchParams.set("oauth_error", message.slice(0, 160));
          return new Response(null, {
            status: 302,
            headers: {
              location: target.toString(),
              "set-cookie": clear,
              "cache-control": "no-store",
            },
          });
        }
      },
    },
  },
});
