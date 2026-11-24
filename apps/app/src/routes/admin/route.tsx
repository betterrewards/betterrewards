import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import {
  Banknote,
  BarChart3,
  LayoutDashboard,
  ListChecks,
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
  return (
    <AppShell
      email={viewer.email}
      name={viewer.name}
      role={viewer.role === "owner" ? t("roles.owner") : t("roles.admin")}
      account={{
        label: viewer.role === "owner" ? t("roles.ownerAccount") : t("roles.adminAccount"),
        to: "/admin/settings",
      }}
      promo={{
        eyebrow: t("promoAdmin.eyebrow"),
        title: t("promoAdmin.title"),
        cta: t("promoAdmin.cta"),
        to: "/admin/partners",
        search: { invite: true },
      }}
      nav={[
        {
          items: [
            { to: "/admin", label: t("overview"), icon: LayoutDashboard, exact: true },
            { to: "/admin/programs", label: t("programs"), icon: Workflow },
            {
              to: "/admin/partners",
              label: t("partners"),
              icon: Users,
              badge: counts.pendingPartners,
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
            },
          ],
        },
        {
          label: t("groups.insightsSettings"),
          items: [
            { to: "/admin/analytics", label: t("analytics"), icon: BarChart3 },
            {
              to: "/admin/settings",
              label: t("settings"),
              icon: Settings,
              badge: counts.networkApplications,
              includes: [
                "/admin/stripe",
                "/admin/install",
                "/admin/webhooks",
                "/admin/network",
                "/admin/audit",
              ],
            },
          ],
        },
      ]}
    >
      <Outlet />
    </AppShell>
  );
}
