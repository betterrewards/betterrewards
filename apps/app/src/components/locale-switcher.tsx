import { useRouter } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { setClientLocale } from "~/i18n/client-locale";
import { setLocale } from "~/i18n/locale";
import { LOCALE_NAMES, LOCALES } from "~/i18n/messages";
import { cn } from "~/lib/utils";

/** The language in use, and changing it: the page follows at once, the cookie remembers it. */
export function useLanguage() {
  const router = useRouter();
  const change = (value: string) => {
    const next = LOCALES.find((item) => item === value);
    if (!next) return;
    setClientLocale(next);
    void setLocale({ data: { locale: next } }).then(() => router.invalidate());
  };
  return [useLocale(), change] as const;
}

/** The language on pages without settings: for visitors, and while an account is set up. */
export function LocaleSwitcher({ className }: { className?: string }) {
  const tc = useTranslations("common");
  const [locale, change] = useLanguage();

  return (
    <div
      className={cn(
        // The covering <select> takes the taps, so the wrapper grows to 44px on coarse pointers.
        "relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border bg-card pr-2 pl-2.5 text-sm text-foreground focus-within:ring-2 focus-within:ring-ring/50 pointer-coarse:min-h-11",
        className,
      )}
    >
      <span aria-hidden className="whitespace-nowrap">
        {LOCALE_NAMES[locale]}
      </span>
      <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <select
        aria-label={tc("language")}
        value={locale}
        onChange={(event) => change(event.target.value)}
        className="absolute inset-0 size-full cursor-pointer opacity-0"
      >
        {LOCALES.map((item) => (
          <option key={item} value={item} className="text-foreground">
            {LOCALE_NAMES[item]}
          </option>
        ))}
      </select>
    </div>
  );
}
