import { createFileRoute } from "@tanstack/react-router";
import { currentUser } from "~/server/auth/session.server";
import { getContext } from "~/server/context";
import { errorResponse } from "~/server/http";
import { payoutBatchCsv } from "~/server/services/payouts";

// CSV export of a payout batch, to pay partners outside better-rewards (owner and admins only).
export const Route = createFileRoute("/api/admin/payout-batches/$batchId/csv")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const user = await currentUser();
        if (!user || user.role === "partner") return errorResponse(403, "forbidden", "Admins only");
        const csv = await payoutBatchCsv(getContext().db, params.batchId).catch(() => null);
        if (!csv) return errorResponse(404, "not_found", "Payout batch not found");
        return new Response(csv, {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="payouts-${params.batchId}.csv"`,
            "cache-control": "no-store",
          },
        });
      },
    },
  },
});
