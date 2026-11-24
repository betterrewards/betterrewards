import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

// Commissions are part of the Earnings page now; old links (emails, bookmarks) land there.
export const Route = createFileRoute("/portal/commissions")({
  validateSearch: z.object({ program: z.string().max(64).optional() }),
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/portal/payouts", search });
  },
});
