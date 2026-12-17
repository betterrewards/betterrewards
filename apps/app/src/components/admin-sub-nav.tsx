import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

type SubNavItem = {
  to:
    | "/admin/settings"
    | "/admin/stripe"
    | "/admin/paddle"
    | "/admin/polar"
    | "/admin/creem"
    | "/admin/dodo"
    | "/admin/revenuecat"
    | "/admin/app-store"
    | "/admin/google-play"
    | "/admin/install"
    | "/admin/webhooks"
    | "/admin/network"
    | "/admin/audit"
    | "/admin/commissions"
    | "/admin/conversions";
  label: string;
  exact?: boolean;
};

function SubNav({ items }: { items: SubNavItem[] }) {
  return (
    <nav
      aria-label="Section navigation"
      className="mb-5 flex flex-wrap gap-1.5 border-b pb-3 text-sm"
    >
      {items.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          activeOptions={{ exact: item.exact ?? false }}
          className="rounded-lg px-3 py-1.5 font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground data-[status=active]:bg-primary data-[status=active]:font-semibold data-[status=active]:text-primary-foreground"
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

/** Shared horizontal tab bar across Integrations: Stripe, Tracking, Webhooks & Network. */
export function AdminIntegrationsTabs() {
  const t = useTranslations("nav");
  return (
    <SubNav
      items={[
        { to: "/admin/stripe", label: t("stripe") },
        { to: "/admin/paddle", label: t("paddle") },
        { to: "/admin/polar", label: t("polar") },
        { to: "/admin/creem", label: t("creem") },
        { to: "/admin/dodo", label: t("dodo") },
        { to: "/admin/revenuecat", label: t("revenueCat") },
        { to: "/admin/app-store", label: t("appStore") },
        { to: "/admin/google-play", label: t("googlePlay") },
        { to: "/admin/install", label: t("install") },
        { to: "/admin/webhooks", label: t("webhooks") },
        { to: "/admin/network", label: t("network") },
      ]}
    />
  );
}

/** Shared horizontal tab bar across Settings: General & Audit log. */
export function AdminSettingsTabs() {
  const t = useTranslations("nav");
  return (
    <SubNav
      items={[
        { to: "/admin/settings", label: t("general"), exact: true },
        { to: "/admin/audit", label: t("audit") },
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
