import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Card, Field } from "~/components/kit";
import { Input } from "~/components/ui/input";

/** Another platform the import reads from directly: all it needs is a key, used once. */
export function ImportPlatformCard(props: {
  platform: { name: string; apiKey: { url: string; permissions: readonly string[] } };
  apiKey: string;
  onApiKey: (value: string) => void;
  children?: ReactNode;
}) {
  const t = useTranslations("partners");
  const { name, apiKey } = props.platform;
  return (
    <Card title={name}>
      <div className="grid gap-3">
        <p className="text-sm text-muted-foreground">{t("importPlatformHint", { name })}</p>
        <Field
          label={t("importPlatformKey", { name })}
          htmlFor="import-platform-key"
          required
          hint={
            apiKey.permissions.length > 0
              ? t("importPlatformKeyHint", { permissions: apiKey.permissions.join(", ") })
              : t("importPlatformKeyHintFull", { name })
          }
        >
          <Input
            id="import-platform-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={props.apiKey}
            onChange={(event) => props.onApiKey(event.target.value)}
          />
        </Field>
        <a
          href={apiKey.url}
          target="_blank"
          rel="noreferrer"
          className="justify-self-start text-sm underline underline-offset-2"
        >
          {t("importPlatformKeyLink", { name })}
        </a>
        {props.children}
      </div>
    </Card>
  );
}
