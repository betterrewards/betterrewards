import { formatMinorUnits } from "@betterrewards/core";
import { createFileRoute } from "@tanstack/react-router";
import { currentUser } from "~/server/auth/session.server";
import { getContext } from "~/server/context";
import { errorResponse } from "~/server/http";
import { listConversions } from "~/server/services/insights";

const STATES = ["pending", "approved", "paid", "void"] as const;

function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

// CSV export of attributed conversions (owner and admins only).
export const Route = createFileRoute("/api/admin/conversions/csv")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const user = await currentUser();
        if (!user || user.role === "partner") return errorResponse(403, "forbidden", "Admins only");
        const url = new URL(request.url);
        const programId = url.searchParams.get("program") || undefined;
        const stateParam = url.searchParams.get("state");
        const state = STATES.find((value) => value === stateParam);
        const rows = await listConversions(getContext().db, { programId, state, limit: 10_000 });
        const header = [
          "id",
          "created_at",
          "partner_id",
          "partner_name",
          "program_name",
          "customer_id",
          "source",
          "currency",
          "revenue",
          "commission",
          "state",
          "items",
          "test",
        ];
        const lines = [
          header.join(","),
          ...rows.map((row) =>
            [
              row.id,
              row.createdAt.toISOString(),
              row.partnerId,
              row.partnerName,
              row.programName,
              row.customerId,
              row.source,
              row.currency,
              formatMinorUnits(row.revenue ?? 0, row.currency),
              formatMinorUnits(row.commission, row.currency),
              row.state,
              row.items.map((item) => item.name ?? "unknown").join("; "),
              row.test ? "yes" : "",
            ]
              .map(csvCell)
              .join(","),
          ),
        ];
        return new Response(`${lines.join("\n")}\n`, {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="conversions${state ? `-${state}` : ""}.csv"`,
            "cache-control": "no-store",
          },
        });
      },
    },
  },
});
