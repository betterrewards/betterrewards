import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { Banknote, BarChart3, Compass, LayoutDashboard, Link2, UserRound } from "lucide-react";
import { useTranslations } from "use-intl";
import { AppShell } from "~/components/app-shell";
import { getPartnerOnboardingStatusFn } from "~/server/fns/onboarding";
import { getPartnerNav } from "~/server/fns/portal";
import { getViewer } from "~/server/fns/session";

export const Route = createFileRoute("/portal")({
  beforeLoad: async ({ location }) => {
    const viewer = await getViewer();
    if (!viewer) throw redirect({ to: "/login", search: { next: location.href } });
    let approved = true;
    let canDiscover = false;
    if (viewer.role === "partner") {
      const onboarding = await getPartnerOnboardingStatusFn();
      approved = onboarding.hasApprovedProgram;
      canDiscover = onboarding.hasApprovedProgram && onboarding.hasOtherOpenPrograms;
      // Only an unfinished application sends the partner back to the wizard. One who applied
      // and closed the tab before its summary step goes straight in, e.g. from the welcome
      // email's "get your link".
      if (onboarding.needsOnboarding && !onboarding.requiredComplete) {
        // Keep the program the partner came from (the join page links here with ?program=).
        const search: Record<string, unknown> = location.search;
        const program = typeof search.program === "string" ? search.program : undefined;
        throw redirect({ to: "/portal/onboarding", search: program ? { program } : {} });
      }
    }
    return { viewer, approved, canDiscover };
  },
  // Re-run after every action (router.invalidate), so the badges stay current.
  loader: () => getPartnerNav(),
  component: PortalLayout,
});

function PortalLayout() {
  const t = useTranslations("nav");
  const { viewer, approved, canDiscover } = Route.useRouteContext();
  const counts = Route.useLoaderData();
  return (
    <AppShell
      email={viewer.email}
      name={viewer.name}
      role={t("roles.partner")}
      account={{ label: t("roles.partnerAccount"), to: "/portal/account" }}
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
