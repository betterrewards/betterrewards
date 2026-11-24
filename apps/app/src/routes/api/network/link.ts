import { createFileRoute } from "@tanstack/react-router";
import { getContext } from "~/server/context";
import {
  CONSENT_STATE_COOKIE,
  consentRedirect,
  resolveNetworkConfig,
} from "~/server/services/network";

// Step 1 of linking a network partner: the network's partner page links here. We set a state
// cookie and send the browser to the network, where the partner agrees to share their details.
export const Route = createFileRoute("/api/network/link")({
  server: {
    handlers: {
      GET: async () => {
        const ctx = getContext();
        try {
          const config = await resolveNetworkConfig(ctx.db, ctx.env);
          const { url, state } = await consentRedirect(ctx.db, config);
          const secure = new URL(ctx.env.APP_URL).protocol === "https:" ? "; Secure" : "";
          return new Response(null, {
            status: 302,
            headers: {
              location: url,
              "set-cookie": `${CONSENT_STATE_COOKIE}=${state}; Path=/api/network; HttpOnly; SameSite=Lax; Max-Age=900${secure}`,
              "cache-control": "no-store",
            },
          });
        } catch {
          return new Response("This program is not connected to a network.", { status: 404 });
        }
      },
    },
  },
});
