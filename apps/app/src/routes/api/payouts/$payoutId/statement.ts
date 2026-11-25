import { createFileRoute } from "@tanstack/react-router";
import { currentUser } from "~/server/auth/session.server";
import { getContext } from "~/server/context";
import { errorResponse } from "~/server/http";
import { payoutStatement, statementHtml } from "~/server/services/statement";

// A printable statement of one payout, for the partner it belongs to and for staff.
export const Route = createFileRoute("/api/payouts/$payoutId/statement")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const user = await currentUser();
        if (!user) return errorResponse(401, "unauthorized", "Sign in first");
        const ctx = getContext();
        const statement = await payoutStatement(
          ctx.db,
          [ctx.env.AUTH_SECRET, ctx.env.PREVIOUS_AUTH_SECRET],
          params.payoutId,
        );
        if (!statement || (user.role === "partner" && statement.userId !== user.id)) {
          return errorResponse(404, "not_found", "Payout not found");
        }
        return new Response(statementHtml(statement), {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "private, no-store",
            "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
          },
        });
      },
    },
  },
});
