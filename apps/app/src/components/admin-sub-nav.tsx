import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useTranslations } from "use-intl";

type SubNavItem = {
  to:
    | "/admin/settings"
    | "/admin/webhooks"
    | "/admin/api"
    | "/admin/audit"
    | "/admin/commissions"
    | "/admin/conversions"
    | "/admin/partners"
    | "/admin/partners/groups"
    | "/admin/partners/risk"
    | "/admin/partners/rules"
    | "/admin/programs"
    | "/admin/materials";
  label: string;
  exact?: boolean;
  /** Open-count pill after the label, styled like the sidebar's badges. */
  badge?: number;
  badgeLabel?: string;
};

/** The tab row under a page header; Payouts uses it with buttons instead of links. */
export const subNavClass =
  "mb-5 flex min-h-11 flex-wrap items-center gap-1.5 border-b pb-3 text-sm";
export const subNavItemClass =
  "relative hit-44 inline-flex h-8 cursor-pointer items-center rounded-lg px-3 py-1.5 font-medium text-muted-foreground transition-colors outline-none hover:bg-secondary focus-visible:ring-[3px] focus-visible:ring-ring/50 hover:text-foreground data-[status=active]:bg-card data-[status=active]:font-medium data-[status=active]:text-foreground data-[status=active]:ring-1 data-[status=active]:ring-border";

function SubNav({ items }: { items: SubNavItem[] }) {
  return (
    <nav aria-label="Section navigation" className={subNavClass}>
      {items.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          activeOptions={{ exact: item.exact ?? false }}
          className={subNavItemClass}
        >
          {item.label}
          {item.badge ? (
            <span
              title={item.badgeLabel}
              aria-label={item.badgeLabel}
              className="ml-1.5 rounded-sm bg-foreground/10 px-1.5 py-px text-xs leading-4 font-medium text-foreground tabular-nums"
            >
              {item.badge > 99 ? "99+" : item.badge}
            </span>
          ) : null}
        </Link>
      ))}
    </nav>
  );
}

/** Above a provider's or the tracking page: back to the Integrations overview. */
export function AdminIntegrationsBack() {
  const t = useTranslations("integrations");
  return (
    <Link
      to="/admin/integrations"
      className="relative hit-44 mb-3 inline-flex items-center gap-1.5 rounded-md text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <ArrowLeft className="size-4" aria-hidden />
      {t("back")}
    </Link>
  );
}

/** Shared horizontal tab bar across Settings: General, Notifications & webhooks, API & Audit log. */
export function AdminSettingsTabs() {
  const t = useTranslations("nav");
  return (
    <SubNav
      items={[
        { to: "/admin/settings", label: t("general"), exact: true },
        { to: "/admin/webhooks", label: t("webhooks") },
        { to: "/admin/api", label: t("api") },
        { to: "/admin/audit", label: t("audit") },
      ]}
    />
  );
}

/** Shared tabs across the Partners pages: the list, the groups, the risk hints and who may join. */
export function AdminPartnerTabs(props: { openRiskCount?: number }) {
  const t = useTranslations("nav");
  const openRiskCount = props.openRiskCount ?? 0;
  return (
    <SubNav
      items={[
        { to: "/admin/partners", label: t("partners"), exact: true },
        { to: "/admin/partners/groups", label: t("partnerGroups") },
        {
          to: "/admin/partners/risk",
          label: t("riskHints"),
          badge: openRiskCount > 0 ? openRiskCount : undefined,
          badgeLabel:
            openRiskCount > 0 ? t("badges.riskHints", { count: openRiskCount }) : undefined,
        },
        { to: "/admin/partners/rules", label: t("applicationRules") },
      ]}
    />
  );
}

/** Shared tabs across the Programs pages: the programs and their materials. */
export function AdminProgramTabs() {
  const t = useTranslations("nav");
  return (
    <SubNav
      items={[
        { to: "/admin/programs", label: t("programs"), exact: true },
        { to: "/admin/materials", label: t("materials"), exact: true },
      ]}
    />
  );
}

/** Shared switcher between the Commission Ledger and Attributed Conversions views. */
export function AdminMoneyTabs() {
  const t = useTranslations("nav");
  return (
    <SubNav
      items={[
        { to: "/admin/commissions", label: t("commissions") },
        { to: "/admin/conversions", label: t("conversions") },
      ]}
    />
  );
}
