import { useState } from "react";
import { useTranslations } from "use-intl";
import { BillingPlatformsPicker } from "~/components/billing-platforms-picker";
import {
  Card,
  ConfirmButton,
  CopyField,
  nativeSelectClass,
  StatusBadge,
  useAction,
} from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import type { WithPlatforms } from "~/server/billing/connector";
import type { RevenueCatPublicView } from "~/server/billing/providers/revenuecat/config";
import { saveRevenueCatConfigFn } from "~/server/billing/providers/revenuecat/fns";
import { disconnectBillingProviderFn } from "~/server/fns/providers";

const expoSnippet = (
  instanceUrl: string,
) => `// Expo / React Native (@betterrewards/expo + react-native-purchases)
import { Linking } from "react-native";
import Purchases from "react-native-purchases";
import { BetterRewardsProvider } from "@betterrewards/expo";

export default function App() {
  return (
    <BetterRewardsProvider
      instanceUrl="${instanceUrl}"
      linking={Linking}
      revenueCat={Purchases}
      userId={user?.id} // your RevenueCat appUserID; leave out without accounts
    >
      <RootNavigator />
    </BetterRewardsProvider>
  );
}
// Or manually anywhere in Swift / Kotlin / Flutter / RN:
// Purchases.setAttributes({ betterrewards_referral: clickId });`;

export function RevenueCatConnect({
  config,
  canEdit,
  compact = false,
}: {
  config: WithPlatforms<RevenueCatPublicView>;
  canEdit: boolean;
  compact?: boolean;
}) {
  const tc = useTranslations("common");
  const t = useTranslations("revenueCat");
  const { run, pending } = useAction();

  // Default to enabled when configuring for the first time so saving immediately generates a secret and activates it.
  const [enabled, setEnabled] = useState(config.configured ? config.enabled : true);
  const [mode, setMode] = useState<"sandbox" | "live">(config.mode);

  const managedByEnv = config.source === "environment";
  const disabled = !canEdit || managedByEnv || pending;

  // In the onboarding wizard there is no enable toggle to argue with: connecting is the point,
  // and turning it off again lives under Integrations.
  const effectiveEnabled = compact ? true : enabled;

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(
      () => saveRevenueCatConfigFn({ data: { enabled: effectiveEnabled, mode } }),
      tc("saved"),
    );
  }

  async function handleDisconnect() {
    const res = await run(() => disconnectBillingProviderFn({ data: { provider: "revenuecat" } }));
    if (res?.ok) {
      setEnabled(true);
    }
  }

  const settingsForm = (
    <>
      {managedByEnv ? (
        <p className="mb-3 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          {t("managedByEnv")}
        </p>
      ) : null}

      <form onSubmit={(e) => void handleSave(e)} className="grid gap-3">
        {compact ? null : (
          <div className="flex items-center justify-between rounded-md bg-muted/50 px-3 py-2 text-sm pointer-coarse:min-h-11">
            <label htmlFor="rc-enabled" className="flex items-center self-stretch font-medium">
              {t("enable")}
            </label>
            <input
              id="rc-enabled"
              type="checkbox"
              className="pointer-coarse:size-6"
              checked={enabled}
              disabled={disabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
          </div>
        )}

        <div className="grid gap-1.5">
          <Label htmlFor="rc-mode">{t("environment")}</Label>
          <select
            id="rc-mode"
            value={mode}
            disabled={disabled}
            onChange={(e) => setMode(e.target.value === "live" ? "live" : "sandbox")}
            className={nativeSelectClass}
          >
            <option value="sandbox">{t("sandbox")}</option>
            <option value="live">{t("live")}</option>
          </select>
        </div>

        {compact ? null : (
          <BillingPlatformsPicker
            provider="revenuecat"
            platforms={config.platforms}
            canEdit={canEdit}
          />
        )}

        <p className="text-xs text-muted-foreground">{t("noKeys")}</p>

        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            type="submit"
            size="sm"
            variant={compact ? "outline" : "default"}
            loading={pending}
            disabled={!canEdit || managedByEnv}
          >
            {config.configured && config.enabled ? tc("save") : t("enableGenerate")}
          </Button>
          {canEdit && !managedByEnv && config.hasWebhookSecret ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={pending}
              onClick={() =>
                void run(
                  () =>
                    saveRevenueCatConfigFn({
                      data: { enabled: effectiveEnabled, mode, rotateWebhookSecret: true },
                    }),
                  tc("saved"),
                )
              }
            >
              {t("rotateSecret")}
            </Button>
          ) : null}
          {canEdit && !managedByEnv && config.configured ? (
            <ConfirmButton
              label={t("disconnect")}
              title={tc("disconnectTitle", { provider: "RevenueCat" })}
              description={tc("disconnectHint")}
              confirmLabel={tc("disconnectConfirm", { provider: "RevenueCat" })}
              variant="danger"
              loading={pending}
              onConfirm={() => void handleDisconnect()}
            />
          ) : null}
        </div>
      </form>
    </>
  );

  const webhookBlock = (
    <div className="grid gap-3 text-sm">
      <div>
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("webhookStep1")}</p>
        <CopyField value={config.webhookUrl} />
      </div>

      <div>
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("webhookStep2")}</p>
        {config.authorizationHeader ? (
          <CopyField value={config.authorizationHeader} />
        ) : (
          <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            {config.hasWebhookSecret ? t("ownerOnly") : t("generateFirst")}
          </p>
        )}
      </div>

      {!compact ? (
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("step3")}</p>
          <pre className="w-0 min-w-full overflow-x-auto rounded-md bg-muted/50 p-3 font-mono text-xs">
            {expoSnippet(new URL(config.webhookUrl).origin)}
          </pre>
        </div>
      ) : null}
    </div>
  );

  if (compact) {
    return (
      <div className="grid gap-3">
        <div className="border-t pt-4 first:border-t-0 first:pt-0">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="text-sm font-medium">{t("step1")}</div>
            <StatusBadge state={config.enabled ? "active" : "paused"} />
          </div>
          {settingsForm}
        </div>
        <div className="border-t pt-4 first:border-t-0 first:pt-0">
          <div className="mb-1 text-sm font-medium">{t("step2")}</div>
          {webhookBlock}
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card
        title={t("cardSettings")}
        actions={<StatusBadge state={config.enabled ? "active" : "paused"} />}
      >
        {settingsForm}
      </Card>

      <Card title={t("cardWebhook")}>{webhookBlock}</Card>
    </div>
  );
}
