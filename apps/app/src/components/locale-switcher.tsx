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
        "relative inline-flex shrink-0 items-center",
        variant === "sidebar" ? "h-8" : "h-9",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "invisible pr-7 pl-2.5 whitespace-nowrap",
          variant === "sidebar" ? "text-xs" : "text-sm",
        )}
      >
        {label}
      </span>
      <select
        aria-label={tc("language")}
        value={locale}
        onChange={(event) => {
          const next = event.target.value === "zh" ? "zh" : "en";
          setClientLocale(next);
          void setLocale({ data: { locale: next } }).then(() => router.invalidate());
        }}
        className={cn(
          "absolute inset-0 size-full cursor-pointer appearance-none rounded-xl border pr-7 pl-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          variant === "sidebar"
            ? "border-sidebar-foreground/30 bg-sidebar-foreground/10 text-xs text-sidebar-foreground"
            : "bg-card text-sm text-foreground",
        )}
      >
        <option value="en" className="text-foreground">
          English
        </option>
        <option value="zh" className="text-foreground">
          中文
        </option>
      </select>
      <ChevronDown
        aria-hidden
        className={cn(
          "pointer-events-none absolute right-2 size-3.5",
          variant === "sidebar" ? "text-sidebar-foreground/80" : "text-muted-foreground",
        )}
      />
    </div>
  );
}
