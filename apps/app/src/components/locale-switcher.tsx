import { useRouter } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { setClientLocale } from "~/i18n/client-locale";
import { setLocale } from "~/i18n/locale";
import { cn } from "~/lib/utils";

/** Shared language picker: updates UI immediately and persists the locale cookie. */
export function LocaleSwitcher({
  variant = "light",
  className,
}: {
  variant?: "light" | "sidebar";
  className?: string;
}) {
  const tc = useTranslations("common");
  const router = useRouter();
  const locale = useLocale();

  const label = locale === "zh" ? "中文" : "English";

  return (
    <div
      className={cn(
        "relative inline-flex shrink-0 items-center gap-1.5 rounded-xl border pr-2 pl-2.5 focus-within:ring-2 focus-within:ring-ring/50",
        variant === "sidebar"
          ? "h-8 border-sidebar-foreground/30 bg-sidebar-foreground/10 text-xs text-sidebar-foreground"
          : "h-9 bg-card text-sm text-foreground",
        className,
      )}
    >
      <span aria-hidden className="whitespace-nowrap">
        {label}
      </span>
      <ChevronDown
        aria-hidden
        className={cn(
          "size-3.5 shrink-0",
          variant === "sidebar" ? "text-sidebar-foreground/80" : "text-muted-foreground",
        )}
      />
      <select
        aria-label={tc("language")}
        value={locale}
        onChange={(event) => {
          const next = event.target.value === "zh" ? "zh" : "en";
          setClientLocale(next);
          void setLocale({ data: { locale: next } }).then(() => router.invalidate());
        }}
        className="absolute inset-0 size-full cursor-pointer opacity-0"
      >
        <option value="en" className="text-foreground">
          English
        </option>
        <option value="zh" className="text-foreground">
          中文
        </option>
      </select>
    </div>
  );
}
