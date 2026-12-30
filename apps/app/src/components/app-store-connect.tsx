import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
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
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import type { WithPlatforms } from "~/server/billing/connector";
import type { AppStorePublicView } from "~/server/billing/providers/app-store/config";
import { APP_STORE_CONNECT_KEYS_URL, parseAppleKeyFileName } from "~/lib/store-setup";
import {
  listAppleAppsFn,
  saveAppStoreConfigFn,
  syncAppStoreHistoryFn,
  testAppStoreConnectionFn,
} from "~/server/billing/providers/app-store/fns";
import { disconnectBillingProviderFn } from "~/server/fns/providers";

const STOREKIT_SNIPPET = `// @betterrewards/expo, with expo-iap or react-native-iap.
// 1. Who the user is, in your root layout:
<BetterRewardsProvider linking={Linking} userId={user?.id}>
// 2. Buy with the same id: appAccountToken: user.id (a UUID)
// 3. After each purchase, and on start with getAvailablePurchases():
await reportPurchases(purchases); // from useBetterRewards()
// Server verifies via Apple Get Transaction Info API (zero client trust).`;

export function AppStoreConnect({
  config,
  canEdit,
  compact = false,
}: {
  config: WithPlatforms<AppStorePublicView>;
  canEdit: boolean;
  compact?: boolean;
}) {
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const t = useTranslations("appStore");
  const { run, pending } = useAction();

  // Default to enabled when configuring for the first time so saving immediately activates it.
  const [enabled, setEnabled] = useState(config.configured ? config.enabled : true);
  const [mode, setMode] = useState<"sandbox" | "live">(config.mode);
  const [bundleId, setBundleId] = useState(config.bundleId ?? "");
  const [keyId, setKeyId] = useState(config.keyId ?? "");
  const [issuerId, setIssuerId] = useState(config.issuerId ?? "");
  const [privateKeyPem, setPrivateKeyPem] = useState("");
  const [keyFile, setKeyFile] = useState<"team" | "in_app_purchase" | "unknown" | null>(null);
  const [apps, setApps] = useState<{ id: string; bundleId: string; name: string }[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);

  const managedByEnv = config.source === "environment";
  const disabled = !canEdit || managedByEnv || pending;

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTestResult(null);
    const res = await run(
      () =>
        saveAppStoreConfigFn({
          data: {
            enabled,
            mode,
            bundleId: bundleId.trim() || null,
            keyId: keyId.trim() || null,
            issuerId: issuerId.trim() || null,
            ...(privateKeyPem.trim() ? { privateKeyPem: privateKeyPem.trim() } : {}),
          },
        }),
      tc("saved"),
    );
    if (res?.ok) {
      setPrivateKeyPem("");
      setKeyFile(null);
      // Read only: the app's notification URLs are the owner's, never changed here.
      const n = res.notifications;
      setNotice(
        n && n.missing.length > 0
          ? t("notificationsMissing", {
              envs: n.missing.map((env) => t(`notificationEnv.${env}`)).join(", "),
              url: n.webhookUrl,
            })
          : null,
      );
    }
  }

  /**
   * Reads a downloaded .p8: its name says which key it is and its Key ID. An In-App Purchase key
   * is refused: App Store Connect API does not accept it.
   */
  async function handleKeyFile(file: File | null) {
    if (!file) return;
    const parsed = parseAppleKeyFileName(file.name);
    if (parsed?.type === "in_app_purchase") {
      setKeyFile("in_app_purchase");
      return;
    }
    setKeyFile(parsed ? "team" : "unknown");
    if (parsed) setKeyId(parsed.keyId);
    setPrivateKeyPem((await file.text()).trim());
  }

  async function handleLoadApps() {
    const list = await run(() => listAppleAppsFn());
    if (list) setApps(list);
  }

  async function handleTest() {
    setTestResult(null);
    const res = await run(() => testAppStoreConnectionFn());
    if (!res) return;
    setTestResult(t("authOk", { bundleId: res.bundleId, environment: res.environment }));
  }

  async function handleSyncHistory() {
    setTestResult(null);
    const res = await run(() => syncAppStoreHistoryFn());
    if (!res) return;
    if (res.skipped) {
      setTestResult(t("syncSkipped"));
      return;
    }
    setTestResult(
      t("synced", {
        fetched: res.fetched,
        processed: res.processed,
        duplicates: res.duplicates,
        failed: res.failed,
      }),
    );
  }

  async function handleDisconnect() {
    setTestResult(null);
    const res = await run(() => disconnectBillingProviderFn({ data: { provider: "app_store" } }));
    if (res?.ok) {
      setBundleId("");
      setKeyId("");
      setIssuerId("");
      setPrivateKeyPem("");
      setEnabled(true);
    }
  }

  const credentialsForm = (
    <>
      {managedByEnv ? (
        <p className="mb-3 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          {t("managedByEnv")}
        </p>
      ) : null}

      <form onSubmit={(e) => void handleSave(e)} className="grid gap-3">
        <div className="flex items-center justify-between rounded-md bg-muted/50 px-3 py-2 text-sm pointer-coarse:min-h-11">
          <label htmlFor="apple-enabled" className="flex items-center self-stretch font-medium">
            {t("enable")}
          </label>
          <input
            id="apple-enabled"
            type="checkbox"
            className="pointer-coarse:size-6"
            checked={enabled}
            disabled={disabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="apple-mode">{t("environment")}</Label>
          <select
            id="apple-mode"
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
            provider="app_store"
            platforms={config.platforms}
            canEdit={canEdit}
          />
        )}

        <ol className="grid gap-4 text-sm">
          <li className="grid gap-1.5">
            <span className="font-medium">{t("setupCreateKey")}</span>
            <p className="text-xs text-muted-foreground">{t("setupCreateKeyHint")}</p>
            <div>
              <Button asChild size="sm" variant="outline">
                <a href={APP_STORE_CONNECT_KEYS_URL} target="_blank" rel="noreferrer">
                  {t("setupOpenKeys")}
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
              </Button>
            </div>
          </li>
          <li className="grid gap-1.5">
            <Label htmlFor="apple-key-file" className="font-medium">
              {t("setupUploadKey")}
            </Label>
            <Input
              id="apple-key-file"
              type="file"
              accept=".p8"
              disabled={disabled}
              onChange={(e) => void handleKeyFile(e.target.files?.[0] ?? null)}
            />
            {keyFile === "in_app_purchase" ? (
              <p role="alert" className="text-xs text-destructive">
                {t("setupIapKeyRejected")}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {keyFile === "team"
                  ? t("setupKeyDetected", { keyId })
                  : keyFile === "unknown"
                    ? t("setupUnknownKeyFile")
                    : config.hasPrivateKey && config.keyId
                      ? t("setupKeySaved", { keyId: config.keyId })
                      : t("setupUploadKeyHint")}
              </p>
            )}
          </li>
          <li className="grid gap-1.5">
            <Label htmlFor="apple-issuer-id" className="font-medium">
              {t("setupIssuer")}
            </Label>
            <Input
              id="apple-issuer-id"
              value={issuerId}
              disabled={disabled}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              onChange={(e) => setIssuerId(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">{t("setupIssuerHint")}</p>
          </li>
          <li className="grid gap-1.5">
            <Label htmlFor="apple-bundle-id" className="font-medium">
              {t("setupApp")}
            </Label>
            {apps && apps.length > 0 ? (
              <select
                id="apple-bundle-id"
                className={nativeSelectClass}
                value={bundleId}
                disabled={disabled}
                onChange={(e) => setBundleId(e.target.value)}
              >
                <option value="">{t("setupPickApp")}</option>
                {apps.map((app) => (
                  <option key={app.id} value={app.bundleId}>
                    {`${app.name} (${app.bundleId})`}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                id="apple-bundle-id"
                value={bundleId}
                disabled={disabled}
                placeholder="com.example.app"
                onChange={(e) => setBundleId(e.target.value)}
              />
            )}
            {config.hasPrivateKey && canEdit ? (
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  loading={pending}
                  onClick={() => void handleLoadApps()}
                >
                  {t("setupLoadApps")}
                </Button>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{t("setupAppHint")}</p>
            )}
          </li>
        </ol>

        {notice ? <p className="rounded-md bg-muted/50 px-3 py-2 text-xs">{notice}</p> : null}

        <details className="rounded-md bg-muted/40 p-3">
          <summary className="cursor-pointer text-sm font-medium">{t("setupManual")}</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="apple-key-id">{t("keyId")}</Label>
              <Input
                id="apple-key-id"
                value={keyId}
                disabled={disabled}
                placeholder="ABC123DEF4"
                onChange={(e) => setKeyId(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="apple-p8">
                {t("privateKey")}
                {config.hasPrivateKey ? (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    {t("savedEncrypted")}
                  </span>
                ) : null}
              </Label>
              <Textarea
                id="apple-p8"
                rows={3}
                value={privateKeyPem}
                disabled={disabled}
                placeholder={"-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"}
                className="font-mono text-xs"
                onChange={(e) => setPrivateKeyPem(e.target.value)}
              />
            </div>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">{t("privateKeyHint")}</p>
        </details>

        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            type="submit"
            size="sm"
            variant={compact ? "outline" : "default"}
            loading={pending}
            disabled={!canEdit || managedByEnv}
          >
            {tc("save")}
          </Button>
          {canEdit && config.hasPrivateKey ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={pending}
                onClick={() => void handleTest()}
              >
                {t("verify")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={pending}
                disabled={!config.enabled}
                onClick={() => void handleSyncHistory()}
              >
                {t("syncHistory")}
              </Button>
            </>
          ) : null}
          {canEdit && !managedByEnv && config.configured ? (
            <ConfirmButton
              label={t("disconnect")}
              title={tc("disconnectTitle", { provider: "Apple App Store" })}
              description={tc("disconnectHint")}
              confirmLabel={tc("disconnectConfirm", { provider: "Apple App Store" })}
              variant="danger"
              loading={pending}
              onConfirm={() => void handleDisconnect()}
            />
          ) : null}
        </div>

        {config.lastSyncedAt ? (
          <p className="text-xs text-muted-foreground">
            {t("lastSync", {
              date: formatDateTime(config.lastSyncedAt, locale, timeZone),
            })}
          </p>
        ) : null}

        {testResult ? (
          <p className="rounded-md bg-muted/50 px-3 py-2 text-xs">{testResult}</p>
        ) : null}
      </form>
    </>
  );

  const integrationBlock = (
    <div className="grid gap-3 text-sm">
      <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
        {t("integrationIntro")}
      </p>

      <div>
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("endpoint")}</p>
        <CopyField value={config.reportConversionUrl} />
      </div>

      {!compact ? (
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("storekit")}</p>
          <pre className="w-0 min-w-full overflow-x-auto rounded-md bg-muted/50 p-3 font-mono text-xs">
            {STOREKIT_SNIPPET}
          </pre>
        </div>
      ) : null}

      <details className="rounded-md bg-muted/40 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
          {t("webhookSummary")}
        </summary>
        <div className="mt-2.5 grid gap-2">
          <p className="text-xs text-muted-foreground">{t("webhookHint")}</p>
          <CopyField value={config.webhookUrl} />
        </div>
      </details>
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
          {credentialsForm}
        </div>
        <div className="border-t pt-4 first:border-t-0 first:pt-0">
          <div className="mb-1 text-sm font-medium">{t("step2")}</div>
          {integrationBlock}
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card
        title={t("cardCredentials")}
        actions={<StatusBadge state={config.enabled ? "active" : "paused"} />}
      >
        {credentialsForm}
      </Card>

      <Card title={t("cardIntegration")}>{integrationBlock}</Card>
    </div>
  );
}
