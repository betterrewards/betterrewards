import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import { ArrowRight, ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { BrandMark } from "~/components/brand";
import { ThemeToggle } from "~/components/theme";
import { Button } from "~/components/ui/button";
import { setLocale } from "~/i18n/locale";
import { authClient } from "~/lib/auth-client";

export type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  exact?: boolean;
  /** Things waiting for action on that page; hidden at 0. */
  badge?: number;
  /** Pages without their own menu item that belong under this one (for the breadcrumb). */
  includes?: string[];
};
export type NavGroup = { label?: string; items: NavItem[] };
export type ShellPromo = {
  eyebrow: string;
  title: string;
  cta: string;
  to: string;
  search?: Record<string, unknown>;
};

/** The item for the current page: an exact match, otherwise the longest matching prefix. */
function activeItem(groups: NavGroup[], pathname: string): NavItem | undefined {
  return groups
    .flatMap((group) => group.items)
    .flatMap((item) => [item.to, ...(item.includes ?? [])].map((to) => ({ item, to })))
    .filter(({ item, to }) =>
      item.exact && to === item.to
        ? pathname === to
        : pathname === to || pathname.startsWith(`${to}/`),
    )
    .toSorted((a, b) => b.to.length - a.to.length)[0]?.item;
}

export function AppShell(props: {
  nav: NavGroup[];
  email: string;
  name?: string | null;
  role: string;
  account: { label: string; to: string };
  promo?: ShellPromo;
  children: ReactNode;
}) {
  const t = useTranslations("common");
  const router = useRouter();
  const locale = useLocale();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const current = activeItem(props.nav, pathname);
  const displayName = props.name?.trim() || props.email;
  // The card only shows when it fits under the navigation, so it is never cut off.
  const itemCount = props.nav.reduce((total, group) => total + group.items.length, 0);
  const promoVisibility =
    itemCount > 9
      ? "[@media(min-width:768px)_and_(min-height:1080px)]:flex"
      : "[@media(min-width:768px)_and_(min-height:820px)]:flex";

  return (
    <div className="halftone min-h-screen bg-sidebar md:flex">
      <aside className="flex flex-none flex-col gap-4 px-3.5 pt-5 pb-3 text-sidebar-foreground md:sticky md:top-0 md:h-screen md:w-[241px] md:gap-[22px] md:overflow-y-auto md:pb-5">
        <div className="flex items-center justify-between gap-2 px-2.5 pt-1">
          <Link to="/" className="min-w-0 font-display text-[25px] leading-none">
            <BrandMark />
          </Link>
          <span className="flex-none rounded-full border border-sidebar-foreground/40 px-2 py-1 font-mono text-[10px] leading-none tracking-[0.12em] uppercase md:hidden">
            {props.role}
          </span>
        </div>
        <Link
          to={props.account.to}
          className="hidden items-center gap-3 rounded-2xl border border-sidebar-foreground/20 bg-sidebar-foreground/10 p-2.5 transition-colors hover:bg-sidebar-foreground/15 md:flex"
        >
          <span className="flex size-9 flex-none items-center justify-center rounded-[10px] bg-chart-2 font-display text-lg text-[#17183b]">
            {displayName.charAt(0).toUpperCase()}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold">{displayName}</span>
            <span className="block truncate text-xs text-sidebar-foreground/70">
              {props.account.label}
            </span>
          </span>
        </Link>
        <nav className="flex gap-1 overflow-x-auto pb-1 md:flex-col md:overflow-visible md:pb-0">
          {props.nav.map((group, index) => (
            <div key={group.label ?? index} className="flex gap-1 md:contents">
              {group.label ? (
                <span
                  aria-hidden="true"
                  className="px-2.5 pt-3.5 pb-1.5 text-[11px] font-semibold tracking-[0.18em] text-[#fac28e] uppercase first:pt-0 max-md:hidden"
                >
                  {group.label}
                </span>
              ) : null}
              {group.items.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  activeOptions={{ exact: item.exact ?? false }}
                  className="flex h-[42px] flex-none items-center gap-3 rounded-xl px-3 text-sm font-medium whitespace-nowrap text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[status=active]:bg-sidebar-primary data-[status=active]:font-semibold data-[status=active]:text-sidebar-primary-foreground"
                >
                  <item.icon className="size-[18px]" aria-hidden />
                  {item.label}
                  {item.badge ? (
                    <span className="ml-auto rounded-full bg-chart-2 px-1.5 py-px font-mono text-[11px] leading-4 font-semibold text-[#17183b]">
                      {item.badge > 99 ? "99+" : item.badge}
                    </span>
                  ) : null}
                </Link>
              ))}
            </div>
          ))}
        </nav>
        {props.promo ? (
          <div
            className={`relative mt-auto hidden flex-none flex-col gap-2.5 overflow-hidden rounded-[20px] bg-[#fcebd2] p-[18px] text-[#17183b] ${promoVisibility}`}
          >
            <span
              aria-hidden="true"
              className="halftone absolute -top-9 -right-10 size-[110px] rounded-full bg-chart-2"
            />
            <span className="relative font-mono text-[10px] tracking-[0.14em] text-[#4a4b6a] uppercase">
              {props.promo.eyebrow}
            </span>
            <span className="relative font-display text-[22px] leading-[1.05]">
              {props.promo.title}
            </span>
            <Link
              to={props.promo.to}
              search={props.promo.search}
              className="relative inline-flex h-9 items-center gap-1.5 self-start rounded-full bg-[#1c2bb5] px-3.5 text-xs font-bold tracking-[0.06em] text-[#fcebd2] uppercase"
            >
              {props.promo.cta}
              <ArrowRight className="size-3" aria-hidden />
            </Link>
          </div>
        ) : null}
      </aside>
      <div className="min-w-0 flex-1 md:py-2.5 md:pr-2.5">
        <div className="flex min-h-[calc(100vh-120px)] flex-col rounded-t-3xl bg-background md:min-h-[calc(100vh-20px)] md:rounded-3xl">
          <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-4 py-3.5 sm:px-6">
            <nav
              aria-label={t("breadcrumb")}
              className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground"
            >
              <span className="truncate">{props.role}</span>
              {current ? (
                <>
                  <ChevronRight className="size-3.5 flex-none" aria-hidden />
                  <span aria-current="page" className="truncate font-semibold text-foreground">
                    {current.label}
                  </span>
                </>
              ) : null}
            </nav>
            <div className="ml-auto flex items-center gap-2.5">
              <select
                aria-label={t("language")}
                className="h-9 rounded-xl border bg-card px-2.5 text-sm"
                value={locale}
                onChange={(event) => {
                  void setLocale({
                    data: { locale: event.target.value === "zh" ? "zh" : "en" },
                  }).then(() => router.invalidate());
                }}
              >
                <option value="en">English</option>
                <option value="zh">中文</option>
              </select>
              <ThemeToggle
                labels={{ light: t("themeLight"), dark: t("themeDark"), system: t("themeSystem") }}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void authClient.signOut().then(() => router.navigate({ to: "/login" }));
                }}
              >
                {t("signOut")}
              </Button>
            </div>
          </header>
          <main className="mx-auto w-full max-w-[1240px] flex-1 px-4 pt-7 pb-9 sm:px-6">
            {props.children}
          </main>
        </div>
      </div>
    </div>
  );
}
