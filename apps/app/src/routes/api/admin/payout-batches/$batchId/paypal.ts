import { createFileRoute } from "@tanstack/react-router";
import { currentUser } from "~/server/auth/session.server";
import { getContext } from "~/server/context";
import { errorResponse } from "~/server/http";
import { payoutBatchPaypalCsv } from "~/server/services/payouts";

// PayPal Payouts upload file for one currency of a batch (owner and admins only).
export const Route = createFileRoute("/api/admin/payout-batches/$batchId/paypal")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        const user = await currentUser();
        if (!user || user.role === "partner") return errorResponse(403, "forbidden", "Admins only");
        const currency = new URL(request.url).searchParams.get("currency")?.toLowerCase() ?? "";
        if (!/^[a-z]{3}$/.test(currency)) {
          return errorResponse(
            400,
            "invalid_currency",
            "Pass ?currency=usd (one file per currency)",
          );
        }
        const ctx = getContext();
        const result = await payoutBatchPaypalCsv(ctx.db, {
          batchId: params.batchId,
          currency,
          authSecret: ctx.env.AUTH_SECRET,
        }).catch(() => null);
        if (!result) return errorResponse(404, "not_found", "Payout batch not found");
        if (result.rows === 0) {
          return errorResponse(
            404,
            "no_paypal_payouts",
            "No pending PayPal payouts in this currency",
          );
        }
        return new Response(result.csv, {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="paypal-${params.batchId}-${currency}.csv"`,
            "cache-control": "no-store",
            "x-skipped-payouts": String(result.skipped),
          },
        });
      },
    },
  },
});
