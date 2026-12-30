import { useTranslations } from "use-intl";
import { Card, Field, nativeSelectClass } from "~/components/kit";
import { useLanguage } from "~/components/locale-switcher";
import { LOCALE_NAMES, LOCALES } from "~/i18n/messages";

/** A person's own settings, on the console's settings page: they change nothing for others. */
export function PreferencesCard() {
  const t = useTranslations("preferences");
  const tc = useTranslations("common");
  const [locale, change] = useLanguage();
  return (
    <Card title={t("title")}>
      <p className="-mt-2 mb-4 text-sm text-muted-foreground">{t("hint")}</p>
      <Field label={tc("language")} htmlFor="preferences-language">
        <select
          id="preferences-language"
          className={nativeSelectClass}
          value={locale}
          onChange={(event) => change(event.target.value)}
        >
          {LOCALES.map((item) => (
            <option key={item} value={item} lang={item}>
              {LOCALE_NAMES[item]}
            </option>
          ))}
        </select>
      </Field>
    </Card>
  );
}
