import { createFileRoute } from "@tanstack/react-router";
import { currentUser } from "~/server/auth/session.server";
import { getContext } from "~/server/context";
import { errorResponse } from "~/server/http";
import { recordAudit } from "~/server/services/audit";
import { payoutBatchCsv } from "~/server/services/payouts";

const SAFE_BATCH_ID = /^[A-Za-z0-9_-]{1,64}$/;

// CSV export of a payout batch, to pay partners outside betterrewards (owner and admins only).
export const Route = createFileRoute("/api/admin/payout-batches/$batchId/csv")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const user = await currentUser();
        if (!user || user.role === "partner") return errorResponse(403, "forbidden", "Admins only");
        if (!SAFE_BATCH_ID.test(params.batchId)) {
          return errorResponse(400, "invalid_batch_id", "Invalid payout batch id");
        }
        const ctx = getContext();
        const csv = await payoutBatchCsv(ctx.db, params.batchId, [
          ctx.env.AUTH_SECRET,
          ctx.env.PREVIOUS_AUTH_SECRET,
        ]).catch(() => null);
        if (!csv) return errorResponse(404, "not_found", "Payout batch not found");
        await recordAudit(ctx.db, {
          type: "payout_batch.exported",
          actorUserId: user.id,
          subjectType: "payout_batch",
          subjectId: params.batchId,
          data: { format: "csv" },
        });
        // A byte-order mark so Excel reads the UTF-8 (names in Chinese, accents) correctly.
        return new Response(`\uFEFF${csv}`, {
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
