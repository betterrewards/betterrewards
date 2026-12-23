import { redirect } from "@tanstack/react-router";
import { externalPortalUrl } from "~/lib/partner-portal";
import { getExternalPortal } from "~/server/fns/session";

/** Sends a visitor of the partner portal to the console used instead of it, when there is one. */
export async function leaveForExternalPortal(location: {
  pathname: string;
  search: Record<string, unknown>;
}): Promise<void> {
  const portal = await getExternalPortal();
  if (!portal) return;
  const { program } = location.search;
  throw redirect({
    href: externalPortalUrl(portal, {
      pathname: location.pathname,
      ...(typeof program === "string" ? { program } : {}),
    }),
  });
}
