import { Link, useRouter } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Button } from "~/components/ui/button";
import { setLocale } from "~/i18n/locale";
import { authClient } from "~/lib/auth-client";

export type NavItem = { to: string; label: string; icon: LucideIcon; exact?: boolean };

export function AppShell(props: { nav: NavItem[]; email: string; children: ReactNode }) {
  const t = useTranslations("common");
  const router = useRouter();
  const locale = useLocale();
  return (
    <div className="min-h-screen md:grid md:grid-cols-[220px_1fr]">
      <aside className="border-b bg-muted/40 md:min-h-screen md:border-r md:border-b-0">
        <div className="flex items-center justify-between px-4 py-4 md:block">
          <Link to="/" className="text-sm font-semibold tracking-tight">
            {t("appName")}
          </Link>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-3 md:flex-col md:pb-0">
          {props.nav.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              activeOptions={{ exact: item.exact ?? false }}
              className="flex items-center gap-2 rounded-md px-3 py-2 text-sm whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-accent-foreground data-[status=active]:bg-accent data-[status=active]:font-medium data-[status=active]:text-foreground"
            >
              <item.icon className="size-4" aria-hidden />
              {item.label}
            </Link>
          ))}
        </nav>
      </aside>
      <div className="min-w-0">
        <header className="flex items-center justify-end gap-3 border-b px-6 py-3 text-sm">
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
        <main className="mx-auto max-w-6xl px-6 py-8">{props.children}</main>
      </div>
    </div>
  );
}
