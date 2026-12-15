import { createFileRoute, Outlet, redirect, useRouterState } from "@tanstack/react-router";
import {
  Banknote,
  BarChart3,
  LayoutDashboard,
  ListChecks,
  Plug,
  Settings,
  Users,
  Workflow,
} from "lucide-react";
import { useTranslations } from "use-intl";
import { AppShell } from "~/components/app-shell";
import { getAdminNav } from "~/server/fns/admin";
import { getAdminOnboardingStatusFn } from "~/server/fns/onboarding";
import { getViewer } from "~/server/fns/session";

export const Route = createFileRoute("/admin")({
  beforeLoad: async ({ location }) => {
    const viewer = await getViewer();
    if (!viewer) throw redirect({ to: "/login", search: { next: location.href } });
    if (viewer.role === "partner") throw redirect({ to: "/portal" });
    if (viewer.role === "owner") {
      const onboarding = await getAdminOnboardingStatusFn();
      if (onboarding.needsOnboarding) throw redirect({ to: "/admin/onboarding" });
    }
    return { viewer };
  },
  // Re-run after every action (router.invalidate), so the badges stay current.
  loader: () => getAdminNav(),
  component: AdminLayout,
});

function AdminLayout() {
  const t = useTranslations("nav");
  const { viewer } = Route.useRouteContext();
  const counts = Route.useLoaderData();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const showRecruitPromo = counts.activePartners === 0 && !pathname.startsWith("/admin/partners");
  return (
    <AppShell
      email={viewer.email}
      name={viewer.name}
      role={viewer.role === "owner" ? t("roles.owner") : t("roles.admin")}
      account={{
        label: viewer.role === "owner" ? t("roles.ownerAccount") : t("roles.adminAccount"),
        to: "/admin/settings",
      }}
      promo={
        showRecruitPromo
          ? {
              eyebrow: t("promoAdmin.eyebrow"),
              title: t("promoAdmin.title"),
              cta: t("promoAdmin.cta"),
              to: "/admin/partners",
              search: { invite: true },
            }
          : undefined
      }
      nav={[
        {
          label: t("groups.manage"),
          items: [
            { to: "/admin", label: t("overview"), icon: LayoutDashboard, exact: true },
            { to: "/admin/programs", label: t("programs"), icon: Workflow },
            {
              to: "/admin/partners",
              label: t("partners"),
              icon: Users,
              badge: counts.pendingPartners,
              badgeLabel:
                counts.pendingPartners > 0
                  ? t("badges.pendingPartners", { count: counts.pendingPartners })
                  : undefined,
            },
          ],
        },
        {
          label: t("groups.money"),
          items: [
            {
              to: "/admin/commissions",
              label: t("commissions"),
              icon: ListChecks,
              includes: ["/admin/conversions"],
            },
            {
              to: "/admin/payouts",
              label: t("payouts"),
              icon: Banknote,
              badge: counts.payoutsToAct,
              badgeLabel:
                counts.payoutsToAct > 0
                  ? t("badges.payoutsToAct", { count: counts.payoutsToAct })
                  : undefined,
            },
          ],
        },
        {
          label: t("groups.insightsSettings"),
          items: [
            { to: "/admin/analytics", label: t("analytics"), icon: BarChart3 },
            {
              to: counts.integrationsHome,
              label: t("integrations"),
              icon: Plug,
              badge: counts.networkApplications,
              badgeLabel:
                counts.networkApplications > 0
                  ? t("badges.networkApplications", { count: counts.networkApplications })
                  : undefined,
              includes: [
                "/admin/stripe",
                "/admin/revenuecat",
                "/admin/app-store",
                "/admin/google-play",
                "/admin/install",
                "/admin/webhooks",
                "/admin/network",
              ],
            },
            {
              to: "/admin/settings",
              label: t("settings"),
              icon: Settings,
              includes: ["/admin/audit"],
            },
          ],
        },
      ]}
    >
      <Outlet />
    </AppShell>
  );
}
