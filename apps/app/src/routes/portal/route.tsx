import { createFileRoute, type ParsedLocation, Outlet, redirect } from "@tanstack/react-router";
import { Banknote, BarChart3, Compass, LayoutDashboard, Link2, UserRound } from "lucide-react";
import { useTranslations } from "use-intl";
import { AppShell } from "~/components/app-shell";
import { getPartnerShell } from "~/server/fns/session";
import { leaveForExternalPortal } from "~/lib/leave-portal";
import type { PartnerShell } from "~/server/services/shell";

/** The shell, for someone who may see the portal; anyone else is sent where they belong. */
function admitted(shell: PartnerShell, location: ParsedLocation) {
  switch (shell.status) {
    case "signed-out":
      throw redirect({ to: "/login", search: { next: location.href } });
    case "onboarding": {
      // Keep the program the partner came from (the join page links here with ?program=).
      const search: Record<string, unknown> = location.search;
      const program = typeof search.program === "string" ? search.program : undefined;
      throw redirect({ to: "/portal/onboarding", search: program ? { program } : {} });
    }
    default:
      return shell;
  }
}

export const Route = createFileRoute("/portal")({
  // Checked on entering the portal (a page load, or a link from elsewhere), in one request.
  // Moving between its pages skips it: each page's server function checks the session itself,
  // and an expired session sends the visitor to sign in (ErrorPage).
  beforeLoad: async ({ location, cause }) => {
    if (cause !== "enter") return { shell: undefined };
    await leaveForExternalPortal(location);
    return { shell: admitted(await getPartnerShell(), location) };
  },
  // The shell the guard just read; after an action (router.invalidate) a fresh one, so the
  // badges and the approved partner's pages stay current.
  loader: async ({ context, location }) =>
    context.shell ?? admitted(await getPartnerShell(), location),
  component: PortalLayout,
});

function PortalLayout() {
  const t = useTranslations("nav");
  const { viewer, approved, canDiscover, counts } = Route.useLoaderData();
  return (
    <AppShell
      email={viewer.email}
      name={viewer.name}
      image={viewer.image}
      role={t("roles.partner")}
      account={{
        detail: t("roles.partnerAccount"),
        label: t("account"),
        to: "/portal/account",
        icon: UserRound,
      }}
      promo={
        canDiscover
          ? {
              eyebrow: t("promoPortal.eyebrow"),
              title: t("promoPortal.title"),
              cta: t("promoPortal.cta"),
              to: "/portal/programs",
            }
          : undefined
      }
      nav={[
        {
          label: t("groups.earning"),
          // Until a program approves them, partners only need the overview (their application)
          // and their account: the other pages would all be empty.
          items: [
            { to: "/portal", label: t("overview"), icon: LayoutDashboard, exact: true },
            ...(approved
              ? [
                  { to: "/portal/links", label: t("links"), icon: Link2 },
                  {
                    to: "/portal/payouts",
                    label: t("earnings"),
                    icon: Banknote,
                    badge: counts.readyPayouts,
                    badgeLabel:
                      counts.readyPayouts > 0
                        ? t("badges.readyPayouts", { count: counts.readyPayouts })
                        : undefined,
                  },
                  { to: "/portal/analytics", label: t("analytics"), icon: BarChart3 },
                ]
              : []),
          ],
        },
        {
          label: t("groups.account"),
          items: [
            ...(canDiscover
              ? [
                  {
                    to: "/portal/programs",
                    label: t("programs"),
                    icon: Compass,
                    badge: counts.openPrograms,
                    badgeLabel:
                      counts.openPrograms > 0
                        ? t("badges.openPrograms", { count: counts.openPrograms })
                        : undefined,
                  },
                ]
              : []),
            { to: "/portal/account", label: t("account"), icon: UserRound },
          ],
        },
      ]}
    >
      <Outlet />
    </AppShell>
  );
}
