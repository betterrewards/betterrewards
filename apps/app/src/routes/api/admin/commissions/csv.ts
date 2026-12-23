import { formatMinorUnits } from "@betterrewards/core";
import { createFileRoute } from "@tanstack/react-router";
import { currentUser } from "~/server/auth/session.server";
import { getContext } from "~/server/context";
import { errorResponse } from "~/server/http";
import { listEntries } from "~/server/services/queries";

const STATES = ["pending", "approved", "paid", "void"] as const;

function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

// CSV export of commission entries (owner and admins only).
export const Route = createFileRoute("/api/admin/commissions/csv")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const user = await currentUser();
        if (!user || user.role === "partner") return errorResponse(403, "forbidden", "Admins only");
        const url = new URL(request.url);
        const stateParam = url.searchParams.get("state");
        const state = STATES.find((value) => value === stateParam);
        const rows = await listEntries(getContext().db, { state, limit: 10_000 });
        const header = [
          "id",
          "created_at",
          "partner_id",
          "partner_name",
          "kind",
          "state",
          "currency",
          "amount",
          "revenue",
          "source",
          "products",
          "available_at",
          "void_reason",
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
              row.kind,
              row.state,
              row.currency,
              formatMinorUnits(row.amount, row.currency),
              row.revenue != null ? formatMinorUnits(row.revenue, row.currency) : "",
              row.source ?? "",
              row.products.join("; "),
              row.availableAt.toISOString(),
              row.voidReason ?? "",
              row.test ? "yes" : "",
            ]
              .map(csvCell)
              .join(","),
          ),
        ];
        return new Response(`${lines.join("\n")}\n`, {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="commissions${state ? `-${state}` : ""}.csv"`,
            "cache-control": "no-store",
          },
        });
      },
    },
  },
});
