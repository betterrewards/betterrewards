import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import {
  Banknote,
  BarChart3,
  CreditCard,
  Code2,
  LayoutDashboard,
  ListChecks,
  ReceiptText,
  Settings,
  Users,
  Webhook,
  Globe,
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
            { to: "/admin/analytics", label: t("analytics"), icon: BarChart3 },
          ],
        },
        {
          label: t("groups.partnersPrograms"),
          items: [
            {
              to: "/admin/partners",
              label: t("partners"),
              icon: Users,
              badge: counts.pendingPartners,
            },
            { to: "/admin/programs", label: t("programs"), icon: Workflow },
          ],
        },
        {
          label: t("groups.money"),
          items: [
            { to: "/admin/conversions", label: t("conversions"), icon: ReceiptText },
            { to: "/admin/commissions", label: t("commissions"), icon: ListChecks },
            {
              to: "/admin/payouts",
              label: t("payouts"),
              icon: Banknote,
              badge: counts.payoutsToAct,
            },
          ],
        },
        {
          label: t("groups.connections"),
          items: [
            { to: "/admin/install", label: t("install"), icon: Code2 },
            { to: "/admin/stripe", label: t("stripe"), icon: CreditCard },
            { to: "/admin/webhooks", label: t("webhooks"), icon: Webhook },
            // betterrewards.network is optional: listed once connected (Settings links to it).
            ...(counts.showNetwork
              ? [
                  {
                    to: "/admin/network",
                    label: t("network"),
                    icon: Globe,
                    badge: counts.networkApplications,
                  },
                ]
              : []),
          ],
        },
        // The audit log is under Settings.
        {
          items: [
            {
              to: "/admin/settings",
              label: t("settings"),
              icon: Settings,
              includes: counts.showNetwork ? ["/admin/audit"] : ["/admin/audit", "/admin/network"],
            },
          ],
        },
      ]}
    >
      <Outlet />
    </AppShell>
  );
}
