import {
  createFileRoute,
  type ParsedLocation,
  Outlet,
  redirect,
  useRouterState,
} from "@tanstack/react-router";
import {
  AppWindow,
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
import { useHostingEnv } from "~/components/brand";
import type { PaletteSearcher } from "~/components/command-palette";
import { searchPaletteFn } from "~/server/fns/admin";
import { getAdminShell } from "~/server/fns/session";
import type { AdminShell } from "~/server/services/shell";

/** The shell, for someone who may see the admin pages; anyone else is sent where they belong. */
function admitted(shell: AdminShell, location: ParsedLocation) {
  switch (shell.status) {
    case "signed-out":
      throw redirect({ to: "/login", search: { next: location.href } });
    case "partner":
      throw redirect({ to: "/portal" });
    case "onboarding":
      throw redirect({ to: "/admin/onboarding" });
    default:
      return shell;
  }
}

export const Route = createFileRoute("/admin")({
  // Checked on entering the admin pages (a page load, or a link from elsewhere), in one request.
  // Moving between them skips it: each page's server function checks the session itself, and an
  // expired session sends the visitor to sign in (ErrorPage).
  beforeLoad: async ({ location, cause }) => ({
    shell: cause === "enter" ? admitted(await getAdminShell(), location) : undefined,
  }),
  // The shell the guard just read; after an action (router.invalidate) a fresh one, so the
  // badges stay current.
  loader: async ({ context, location }) =>
    context.shell ?? admitted(await getAdminShell(), location),
  component: AdminLayout,
});

function AdminLayout() {
  const t = useTranslations("nav");
  const tc = useTranslations("common");
  const tp = useTranslations("palette");
  // The palette's staff search: partners and programs of this instance, by name.
  const paletteSearcher: PaletteSearcher = async (query) => {
    const { partners, programs } = await searchPaletteFn({ data: { q: query } });
    // Materials has no sidebar item of its own (it lives under Programs), so the
    // palette names it as a page when its label matches the search.
    const materialsLabel = t("materials");
    const materialsItem =
      materialsLabel.toLowerCase().includes(query.trim().toLowerCase()) && query.trim()
        ? { id: "page:materials", label: materialsLabel, to: "/admin/materials" }
        : null;
    return [
      {
        id: "partners",
        heading: tp("partners"),
        items: partners.map((partner) => ({
          id: `partner:${partner.id}`,
          label: partner.name,
          detail: `${partner.email} · ${partner.programName}`,
          to: `/admin/partners/${partner.id}`,
        })),
      },
      {
        id: "programs",
        heading: tp("programs"),
        items: programs.map((program) => ({
          id: `program:${program.id}`,
          label: program.name,
          detail: program.slug,
          to: "/admin/programs",
        })),
      },
      ...(materialsItem ? [{ id: "pages", heading: tp("goTo"), items: [materialsItem] }] : []),
    ].filter((group) => group.items.length > 0);
  };
  const hosting = useHostingEnv();
  const { viewer, menu: counts } = Route.useLoaderData();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const showRecruitPromo = counts.activePartners === 0 && !pathname.startsWith("/admin/partners");
  return (
    <AppShell
      paletteSearcher={paletteSearcher}
      email={viewer.email}
      name={viewer.name}
      image={viewer.image}
      role={viewer.role === "owner" ? t("roles.owner") : t("roles.admin")}
      account={{
        detail: viewer.role === "owner" ? t("roles.ownerAccount") : t("roles.adminAccount"),
        label: t("settings"),
        to: "/admin/settings",
        icon: Settings,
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
            { to: "/admin/product-page", label: t("productPage"), icon: AppWindow },
            {
              to: "/admin/programs",
              label: t("programs"),
              icon: Workflow,
              includes: ["/admin/materials"],
            },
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
              to: "/admin/integrations",
              label: t("integrations"),
              icon: Plug,
              includes: [
                "/admin/stripe",
                "/admin/paddle",
                "/admin/polar",
                "/admin/creem",
                "/admin/dodo",
                "/admin/waffo",
                "/admin/revenuecat",
                "/admin/app-store",
                "/admin/google-play",
                "/admin/install",
              ],
            },
            {
              to: "/admin/settings",
              label: t("settings"),
              icon: Settings,
              includes: ["/admin/webhooks", "/admin/api", "/admin/audit"],
            },
          ],
        },
      ]}
    >
      {hosting.notice ? (
        <div
          role="status"
          className="mb-5 rounded-xl border bg-muted px-4 py-2.5 text-sm text-foreground"
        >
          {hosting.notice}
          {hosting.manageUrl ? (
            <>
              {" "}
              <a
                href={hosting.manageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline underline-offset-4"
              >
                {tc("managePlan")}
              </a>
            </>
          ) : null}
        </div>
      ) : null}
      <Outlet />
    </AppShell>
  );
}
