import { createFileRoute } from "@tanstack/react-router";
import { currentUser } from "~/server/auth/session.server";
import { getContext } from "~/server/context";
import { errorResponse } from "~/server/http";
import { exportAccountData } from "~/server/services/account";

// A partner's own data as a JSON download.
export const Route = createFileRoute("/api/portal/export")({
  server: {
    handlers: {
      GET: async () => {
        const user = await currentUser();
        if (!user) return errorResponse(401, "unauthorized", "Sign in first");
        const ctx = getContext();
        const data = await exportAccountData(ctx.db, ctx.env.AUTH_SECRET, user.id);
        return new Response(JSON.stringify(data, null, 2), {
          headers: {
            "content-type": "application/json; charset=utf-8",
            "content-disposition": 'attachment; filename="betterrewards-account.json"',
            "cache-control": "no-store",
          },
        });
      },
    },
  },
});
