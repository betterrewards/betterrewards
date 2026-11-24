import { createFileRoute } from "@tanstack/react-router";
import { findUserRole } from "~/server/auth/auth";
import { getContext } from "~/server/context";
import { OAUTH_COOKIE, startOAuthConnect } from "~/server/services/network";

// Step 1 of OAuth2 one-click connection to betterrewards.network (owner only).
export const Route = createFileRoute("/api/network/oauth/start")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const ctx = getContext();
        const session = await ctx.auth.api.getSession({ headers: request.headers });
        if (!session) {
          const login = new URL("/login", ctx.env.APP_URL);
          login.searchParams.set("next", "/admin/network");
          return Response.redirect(login.toString(), 302);
        }
        const role = await findUserRole(ctx.db, session.user.id);
        if (role !== "owner") {
          return new Response("Owner only", { status: 403 });
        }
        const { url, cookieValue } = await startOAuthConnect(ctx.db, ctx.env);
        const secure = new URL(ctx.env.APP_URL).protocol === "https:" ? "; Secure" : "";
        return new Response(null, {
          status: 302,
          headers: {
            location: url,
            "set-cookie": `${OAUTH_COOKIE}=${cookieValue}; Path=/api/network/oauth; HttpOnly; SameSite=Lax; Max-Age=600${secure}`,
            "cache-control": "no-store",
          },
        });
      },
    },
  },
});
