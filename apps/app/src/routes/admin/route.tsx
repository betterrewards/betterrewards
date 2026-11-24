import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import {
  Banknote,
  BarChart3,
  CreditCard,
  Code2,
  LayoutDashboard,
  ListChecks,
  ReceiptText,
  ScrollText,
  Settings,
  Users,
  Webhook,
  Globe,
  Workflow,
} from "lucide-react";
import { useTranslations } from "use-intl";
import { AppShell } from "~/components/app-shell";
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
  component: AdminLayout,
});

function AdminLayout() {
  const t = useTranslations("nav");
  const { viewer } = Route.useRouteContext();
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
            { to: "/admin/partners", label: t("partners"), icon: Users },
            { to: "/admin/programs", label: t("programs"), icon: Workflow },
          ],
        },
        {
          label: t("groups.money"),
          items: [
            { to: "/admin/conversions", label: t("conversions"), icon: ReceiptText },
            { to: "/admin/commissions", label: t("commissions"), icon: ListChecks },
            { to: "/admin/payouts", label: t("payouts"), icon: Banknote },
          ],
        },
        {
          label: t("groups.connections"),
          items: [
            { to: "/admin/install", label: t("install"), icon: Code2 },
            { to: "/admin/stripe", label: t("stripe"), icon: CreditCard },
            { to: "/admin/webhooks", label: t("webhooks"), icon: Webhook },
            { to: "/admin/network", label: t("network"), icon: Globe },
          ],
        },
        {
          items: [
            { to: "/admin/audit", label: t("audit"), icon: ScrollText },
            { to: "/admin/settings", label: t("settings"), icon: Settings },
          ],
        },
      ]}
    >
      <Outlet />
    </AppShell>
  );
}
