import type { BillingPlatform, BillingProvider } from "@betterrewards/protocol";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { saveBillingPlatformsFn } from "~/server/fns/providers";

const PLATFORMS: readonly BillingPlatform[] = ["web", "ios", "android"];

/**
 * Which platforms a connected billing provider covers. Saved independently of credentials so
 * it also works for providers configured through APPLE_IAP_* / GOOGLE_PLAY_* / REVENUECAT_*.
 */
export function BillingPlatformsPicker({
  provider,
  platforms,
  canEdit,
}: {
  provider: BillingProvider;
  platforms: BillingPlatform[];
  canEdit: boolean;
}) {
  const t = useTranslations("billingPlatforms");
  const tc = useTranslations("common");
  const { run, pending } = useAction();
  const [selected, setSelected] = useState<BillingPlatform[]>(platforms);

  const changed =
    selected.length !== platforms.length ||
    selected.some((platform) => !platforms.includes(platform));
  const disabled = !canEdit || pending || selected.length === 0 || !changed;

  function toggle(platform: BillingPlatform) {
    setSelected((current) =>
      current.includes(platform)
        ? current.filter((item) => item !== platform)
        : PLATFORMS.filter((item) => item === platform || current.includes(item)),
    );
  }

  async function handleSave() {
    const result = await run(
      () => saveBillingPlatformsFn({ data: { provider, platforms: selected } }),
      tc("saved"),
    );
    if (result?.ok) setSelected(result.platforms);
  }

  return (
    <div className="rounded-md border p-3" data-testid={`billing-platforms-${provider}`}>
      <div className="mb-1 text-sm font-medium">{t("title")}</div>
      <p className="mb-2 text-xs text-muted-foreground">{t("hint")}</p>
      <p className="mb-2 text-[11px] text-muted-foreground">{t("defaults")}</p>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {PLATFORMS.map((platform) => (
          <label key={platform} className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              data-testid={`billing-platform-${platform}`}
              checked={selected.includes(platform)}
              disabled={!canEdit || pending}
              onChange={() => toggle(platform)}
            />
            {t(platform)}
          </label>
        ))}
      </div>
      {selected.length === 0 ? <p className="mt-2 text-xs text-destructive">{t("empty")}</p> : null}
      <div className="mt-3">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid={`billing-platforms-save-${provider}`}
          disabled={disabled}
          onClick={() => void handleSave()}
        >
          {t("save")}
        </Button>
      </div>
    </div>
  );
}
