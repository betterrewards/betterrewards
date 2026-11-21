import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import {
  Banknote,
  CreditCard,
  LayoutDashboard,
  ListChecks,
  Settings,
  Users,
  Webhook,
  Globe,
  Workflow,
} from "lucide-react";
import { useTranslations } from "use-intl";
import { AppShell } from "~/components/app-shell";
import { getViewer } from "~/server/fns/session";

export const Route = createFileRoute("/admin")({
  beforeLoad: async ({ location }) => {
    const viewer = await getViewer();
    if (!viewer) throw redirect({ to: "/login", search: { next: location.href } });
    if (viewer.role === "partner") throw redirect({ to: "/portal" });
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
      nav={[
        { to: "/admin", label: t("overview"), icon: LayoutDashboard, exact: true },
        { to: "/admin/partners", label: t("partners"), icon: Users },
        { to: "/admin/programs", label: t("programs"), icon: Workflow },
        { to: "/admin/commissions", label: t("commissions"), icon: ListChecks },
        { to: "/admin/payouts", label: t("payouts"), icon: Banknote },
        { to: "/admin/stripe", label: t("stripe"), icon: CreditCard },
        { to: "/admin/webhooks", label: t("webhooks"), icon: Webhook },
        { to: "/admin/network", label: t("network"), icon: Globe },
        { to: "/admin/settings", label: t("settings"), icon: Settings },
      ]}
    >
      <Outlet />
    </AppShell>
  );
}
