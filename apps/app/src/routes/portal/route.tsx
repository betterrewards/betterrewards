import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import {
  Banknote,
  BarChart3,
  Compass,
  LayoutDashboard,
  Link2,
  ListChecks,
  UserRound,
} from "lucide-react";
import { useTranslations } from "use-intl";
import { AppShell } from "~/components/app-shell";
import { getViewer } from "~/server/fns/session";

export const Route = createFileRoute("/portal")({
  beforeLoad: async ({ location }) => {
    const viewer = await getViewer();
    if (!viewer) throw redirect({ to: "/login", search: { next: location.href } });
    return { viewer };
  },
  component: PortalLayout,
});

function PortalLayout() {
  const t = useTranslations("nav");
  const { viewer } = Route.useRouteContext();
  return (
    <AppShell
      email={viewer.email}
      nav={[
        {
          label: t("groups.earning"),
          items: [
            { to: "/portal", label: t("overview"), icon: LayoutDashboard, exact: true },
            { to: "/portal/analytics", label: t("analytics"), icon: BarChart3 },
            { to: "/portal/links", label: t("links"), icon: Link2 },
            { to: "/portal/programs", label: t("programs"), icon: Compass },
          ],
        },
        {
          label: t("groups.money"),
          items: [
            { to: "/portal/commissions", label: t("commissions"), icon: ListChecks },
            { to: "/portal/payouts", label: t("payouts"), icon: Banknote },
          ],
        },
        { items: [{ to: "/portal/account", label: t("account"), icon: UserRound }] },
      ]}
    >
      <Outlet />
    </AppShell>
  );
}
