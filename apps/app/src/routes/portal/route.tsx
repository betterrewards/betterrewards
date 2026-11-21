import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { Gift } from "lucide-react";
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
      nav={[{ to: "/portal", label: t("portal"), icon: Gift, exact: true }]}
    >
      <Outlet />
    </AppShell>
  );
}
