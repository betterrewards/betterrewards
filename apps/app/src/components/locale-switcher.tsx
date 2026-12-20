import { useRouter } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { setClientLocale } from "~/i18n/client-locale";
import { setLocale } from "~/i18n/locale";
import { cn } from "~/lib/utils";

/** Shared language picker: updates UI immediately and persists the locale cookie. */
export function LocaleSwitcher({ className }: { className?: string }) {
  const tc = useTranslations("common");
  const router = useRouter();
  const locale = useLocale();

  const label = locale === "zh" ? "中文" : "English";

  return (
    <div
      className={cn(
        // The covering <select> takes the taps, so the wrapper grows to 44px on coarse pointers.
        "relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border bg-card pr-2 pl-2.5 text-sm text-foreground focus-within:ring-2 focus-within:ring-ring/50 pointer-coarse:min-h-11",
        className,
      )}
    >
      <span aria-hidden className="whitespace-nowrap">
        {label}
      </span>
      <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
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
