import { createFileRoute } from "@tanstack/react-router";
import { getContext } from "~/server/context";
import { ServiceError } from "~/server/services/errors";
import { createPartnerLinkRedirect, resolveNetworkConfig } from "~/server/services/network";

// Existing signed-in partner on this instance clicks "Connect to betterrewards.network".
export const Route = createFileRoute("/api/network/link-account")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const ctx = getContext();
        const session = await ctx.auth.api.getSession({ headers: request.headers });
        if (!session) {
          const login = new URL("/login", ctx.env.APP_URL);
          login.searchParams.set("next", "/portal/programs");
          return Response.redirect(login.toString(), 302);
        }
        try {
          const config = await resolveNetworkConfig(ctx.db, ctx.env);
          const url = await createPartnerLinkRedirect(ctx.db, config, {
            id: session.user.id,
            email: session.user.email,
            name: session.user.name,
          });
          return new Response(null, {
            status: 302,
            headers: { location: url, "cache-control": "no-store" },
          });
        } catch (error) {
          const status = error instanceof ServiceError ? error.status : 400;
          const message = error instanceof ServiceError ? error.message : "Unable to link account";
          return new Response(message, {
            status,
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
          });
        }
      },
    },
  },
});
