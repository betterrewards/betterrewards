import { createFileRoute, redirect } from "@tanstack/react-router";
import { getViewer } from "~/server/fns/session";

// Sends each role to its home: staff to the admin UI, everyone else to the partner portal.
export const Route = createFileRoute("/")({
  beforeLoad: async () => {
    const viewer = await getViewer();
    if (!viewer) throw redirect({ to: "/login" });
    throw redirect({ to: viewer.role === "partner" ? "/portal" : "/admin" });
  },
});
