import { Link, useRouter } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { BrandMark } from "~/components/brand";
import { ThemeToggle } from "~/components/theme";
import { Button } from "~/components/ui/button";
import { setLocale } from "~/i18n/locale";
import { authClient } from "~/lib/auth-client";

export type NavItem = { to: string; label: string; icon: LucideIcon; exact?: boolean };
/** A run of items with an optional section label; unlabeled groups render without a heading. */
export type NavGroup = { label?: string; items: NavItem[] };

export function AppShell(props: { nav: NavGroup[]; email: string; children: ReactNode }) {
  const t = useTranslations("common");
  const router = useRouter();
  const locale = useLocale();
  return (
    <div className="min-h-screen md:grid md:grid-cols-[220px_minmax(0,1fr)]">
      <aside className="halftone bg-sidebar text-sidebar-foreground md:min-h-screen">
        <div className="flex items-center justify-between px-4 py-5 md:block">
          <Link to="/" className="font-display text-lg tracking-tight">
            <BrandMark />
          </Link>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-3 md:flex-col md:pb-0">
          {props.nav.map((group, index) => (
            <div key={group.label ?? index} className="flex gap-1 md:contents">
              {group.label ? (
                <span
                  aria-hidden="true"
                  className="px-3 pt-5 pb-1 text-[11px] font-semibold tracking-wider text-sidebar-foreground/50 uppercase max-md:hidden"
                >
                  {group.label}
                </span>
              ) : null}
              {group.items.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  activeOptions={{ exact: item.exact ?? false }}
                  className="flex items-center gap-2 rounded-md px-3 py-2 text-sm whitespace-nowrap text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[status=active]:bg-sidebar-primary data-[status=active]:font-medium data-[status=active]:text-sidebar-primary-foreground"
                >
                  <item.icon className="size-4" aria-hidden />
                  {item.label}
                </Link>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      <div className="min-w-0">
        <header className="flex flex-wrap items-center justify-end gap-3 border-b px-4 py-3 text-sm sm:px-6">
          <select
            aria-label={t("language")}
            className="rounded-md border bg-transparent px-2 py-1 text-xs"
            value={locale}
            onChange={(event) => {
              void setLocale({ data: { locale: event.target.value === "zh" ? "zh" : "en" } }).then(
                () => router.invalidate(),
              );
            }}
          >
            <option value="en">English</option>
            <option value="zh">中文</option>
          </select>
          <ThemeToggle
            labels={{ light: t("themeLight"), dark: t("themeDark"), system: t("themeSystem") }}
          />
          <span className="hidden text-muted-foreground sm:inline">{props.email}</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void authClient.signOut().then(() => router.navigate({ to: "/login" }));
            }}
          >
            {t("signOut")}
          </Button>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">{props.children}</main>
      </div>
    </div>
  );
}
