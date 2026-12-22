import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import { ArrowRight, ChevronRight, type LucideIcon, Search } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslations } from "use-intl";
import { BrandMark } from "~/components/brand";
import {
  CommandPalette,
  type PaletteSearcher,
  useCommandShortcutHint,
} from "~/components/command-palette";
import { LocaleSwitcher } from "~/components/locale-switcher";
import { PoweredByBetterRewards } from "~/components/powered-by";
import { ThemeToggle } from "~/components/theme";
import { Button } from "~/components/ui/button";
import { authClient } from "~/lib/auth-client";

export type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  exact?: boolean;
  /** Things waiting for action on that page; hidden at 0. */
  badge?: number;
  /** Accessible explanation & hover tooltip for the badge count. */
  badgeLabel?: string;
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
  /** Server search for the ⌘K palette; staff layouts pass it, the partner portal leaves it out. */
  paletteSearcher?: PaletteSearcher;
  children: ReactNode;
}) {
  const t = useTranslations("common");
  const tp = useTranslations("palette");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const shortcutHint = useCommandShortcutHint();
  const router = useRouter();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const current = activeItem(props.nav, pathname);
  const displayName = props.name?.trim() || props.email;
  // The card only shows when it fits under the navigation, above the badge and the account.
  const itemCount = props.nav.reduce((total, group) => total + group.items.length, 0);
  const promoVisibility =
    itemCount > 9
      ? "[@media(min-width:768px)_and_(min-height:1140px)]:flex"
      : "[@media(min-width:768px)_and_(min-height:880px)]:flex";
  // The attribution badge too: on a short screen it would sit half under the fold.
  const badgeVisibility =
    itemCount > 9
      ? "[@media(min-width:768px)_and_(min-height:860px)]:flex"
      : itemCount > 6
        ? "[@media(min-width:768px)_and_(min-height:760px)]:flex"
        : "[@media(min-width:768px)_and_(min-height:680px)]:flex";

  return (
    <div className="min-h-screen bg-sidebar md:flex">
      <aside className="flex flex-none flex-col gap-4 px-3.5 pt-5 pb-3 text-sidebar-foreground md:sticky md:top-0 md:h-screen md:w-[241px] md:gap-[22px] md:pb-5">
        <div className="flex items-center justify-between gap-2 px-2.5 pt-1">
          <Link
            to="/"
            className="relative hit-44 flex min-w-0 flex-1 rounded-md font-display outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <BrandMark fit />
          </Link>
          <span className="flex-none rounded-sm border px-2 py-1 text-xs font-medium md:hidden">
            {props.role}
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() => setPaletteOpen(true)}
          className="hidden w-full justify-start gap-2.5 px-3 text-muted-foreground md:inline-flex"
        >
          <Search className="size-4 flex-none" aria-hidden />
          <span className="flex-1 text-left">{tp("searchButton")}</span>
          {shortcutHint ? (
            <kbd className="rounded border bg-muted px-1.5 py-px font-mono text-xs text-muted-foreground">
              {shortcutHint}
            </kbd>
          ) : null}
        </Button>
        <nav className="flex gap-1 overflow-x-auto pb-1 max-md:pr-6 max-md:[mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)] md:-m-1 md:min-h-0 md:flex-1 md:flex-col md:overflow-y-auto md:p-1">
          {props.nav.map((group, index) => (
            <div key={group.label ?? index} className="flex gap-1 md:contents">
              {group.label ? (
                <span
                  aria-hidden="true"
                  // Each label is the first child of its own group, so `first:` cannot tell the
                  // top group apart: space every group but the first from the items above it.
                  className={`px-3 pb-1 text-xs font-medium text-muted-foreground max-md:hidden ${index === 0 ? "pt-0" : "pt-5"}`}
                >
                  {group.label}
                </span>
              ) : null}
              {group.items.map((item) => {
                const isCurrent = current?.to === item.to;
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    activeOptions={{ exact: item.exact ?? false }}
                    data-current={isCurrent ? "true" : undefined}
                    className="relative hit-44 flex h-9 flex-none items-center gap-3 rounded-lg px-3 text-sm font-medium whitespace-nowrap text-sidebar-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 hover:text-sidebar-accent-foreground data-[current=true]:bg-sidebar-primary data-[current=true]:font-semibold data-[current=true]:text-sidebar-primary-foreground data-[current=true]:ring-1 data-[current=true]:ring-sidebar-border data-[status=active]:bg-sidebar-primary data-[status=active]:font-semibold data-[status=active]:text-sidebar-primary-foreground data-[status=active]:ring-1 data-[status=active]:ring-sidebar-border"
                  >
                    <item.icon className="size-4" aria-hidden />
                    {item.label}
                    {item.badge ? (
                      <span
                        title={item.badgeLabel}
                        aria-label={item.badgeLabel}
                        className="ml-auto rounded-sm bg-foreground/10 px-1.5 py-px text-xs leading-4 font-medium text-foreground tabular-nums"
                      >
                        {item.badge > 99 ? "99+" : item.badge}
                      </span>
                    ) : null}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        {/* Pinned below the menu, which scrolls on its own when the window is short. */}
        <div className="hidden flex-none flex-col gap-3 md:flex">
          {props.promo ? (
            <div
              className={`hidden flex-none flex-col gap-2.5 rounded-xl border border-sidebar-border bg-card p-4 text-card-foreground ${promoVisibility}`}
            >
              <span className="text-xs font-medium text-muted-foreground">
                {props.promo.eyebrow}
              </span>
              <span className="type-section">{props.promo.title}</span>
              <Link
                to={props.promo.to}
                search={props.promo.search}
                className="relative hit-44 inline-flex h-8 items-center gap-1.5 self-start rounded-lg border bg-background px-3 text-xs font-semibold outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                {props.promo.cta}
                <ArrowRight className="size-3" aria-hidden />
              </Link>
            </div>
          ) : null}
          <PoweredByBetterRewards className={`hidden ${badgeVisibility}`} />
          <Link
            to={props.account.to}
            title={props.email}
            className="flex items-center gap-3 rounded-xl border border-sidebar-border bg-sidebar-primary p-2.5 text-sidebar-primary-foreground transition-colors outline-none hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <span className="flex size-9 flex-none items-center justify-center rounded-lg bg-secondary type-section text-foreground">
              {displayName.charAt(0).toUpperCase()}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold" title={displayName}>
                {displayName}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {props.account.label}
              </span>
            </span>
          </Link>
        </div>
      </aside>
      <div className="min-w-0 flex-1 md:py-2.5 md:pr-2.5">
        <div className="flex min-h-[calc(100vh-120px)] flex-col rounded-t-xl bg-background md:min-h-[calc(100vh-20px)] md:rounded-xl md:border">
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
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={tp("title")}
                onClick={() => setPaletteOpen(true)}
                className="md:hidden"
              >
                <Search className="size-4" aria-hidden />
              </Button>
              <LocaleSwitcher />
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
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        nav={props.nav}
        searcher={props.paletteSearcher}
      />
    </div>
  );
}
