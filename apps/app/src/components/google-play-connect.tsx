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
import {
  emailFromServiceAccountJson,
  GOOGLE_CLOUD_SHELL_URL,
  GOOGLE_PLAY_API_LIBRARY_URL,
  GOOGLE_SERVICE_ACCOUNTS_URL,
  googleServiceAccountScript,
  PLAY_CONSOLE_URL,
  playConsoleUsersUrl,
} from "~/lib/store-setup";
import type { WithPlatforms } from "~/server/billing/connector";
import type { GooglePlayPublicView } from "~/server/billing/providers/google-play/config";
import {
  saveGooglePlayConfigFn,
  syncGooglePlayFn,
  testGooglePlayConnectionFn,
} from "~/server/billing/providers/google-play/fns";
import { disconnectBillingProviderFn } from "~/server/fns/providers";

const PLAY_BILLING_SNIPPET = `// @betterrewards/expo, with expo-iap or react-native-iap.
// 1. Who the user is, in your root layout:
<BetterRewardsProvider linking={Linking} userId={user?.id}>
// 2. Buy with the same id: obfuscatedAccountId: user.id
// 3. After each purchase, and on start with getAvailablePurchases():
await reportPurchases(purchases); // from useBetterRewards()
// Server verifies via Google Play subscriptionsv2.get + orders.get (exact paid total).`;

export function GooglePlayConnect({
  config,
  canEdit,
  compact = false,
}: {
  config: WithPlatforms<GooglePlayPublicView>;
  canEdit: boolean;
  compact?: boolean;
}) {
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const t = useTranslations("googlePlay");
  const { run, pending } = useAction();

  // Default to enabled when configuring for the first time so saving immediately activates it.
  const [enabled, setEnabled] = useState(config.configured ? config.enabled : true);
  const [mode, setMode] = useState<"sandbox" | "live">(config.mode);
  const [packageName, setPackageName] = useState(config.packageName ?? "");
  const [serviceAccountJson, setServiceAccountJson] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);
  const [scriptCopied, setScriptCopied] = useState(false);
  const [developer, setDeveloper] = useState("");
  const script = googleServiceAccountScript();
  // The account to invite: from the pasted key, else the saved one.
  const serviceAccountEmail =
    emailFromServiceAccountJson(serviceAccountJson) ?? config.serviceAccountEmail;

  const managedByEnv = config.source === "environment";
  const disabled = !canEdit || managedByEnv || pending;

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTestResult(null);
    const res = await run(
      () =>
        saveGooglePlayConfigFn({
          data: {
            enabled,
            mode,
            packageName: packageName.trim() || null,
            ...(serviceAccountJson.trim() ? { serviceAccountJson: serviceAccountJson.trim() } : {}),
          },
        }),
      tc("saved"),
    );
    if (res?.ok) setServiceAccountJson("");
  }

  async function handleTest() {
    setTestResult(null);
    const res = await run(() => testGooglePlayConnectionFn());
    if (!res) return;
    setTestResult(t("authOk", { packageName: res.packageName, mode: res.mode }));
  }

  async function handleSync() {
    setTestResult(null);
    const res = await run(() => syncGooglePlayFn());
    if (!res) return;
    if (res.skipped) {
      setTestResult(t("syncSkipped"));
      return;
    }
    setTestResult(
      t("synced", {
        voidedFetched: res.voidedFetched,
        voidedProcessed: res.voidedProcessed,
        subscriptionsChecked: res.subscriptionsChecked,
        subscriptionsUpdated: res.subscriptionsUpdated,
        failed: res.failed,
      }),
    );
  }

  async function handleDisconnect() {
    setTestResult(null);
    const res = await run(() => disconnectBillingProviderFn({ data: { provider: "google_play" } }));
    if (res?.ok) {
      setPackageName("");
      setServiceAccountJson("");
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
          <label htmlFor="gplay-enabled" className="flex items-center self-stretch font-medium">
            {t("enable")}
          </label>
          <input
            id="gplay-enabled"
            type="checkbox"
            className="pointer-coarse:size-6"
            checked={enabled}
            disabled={disabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="gplay-mode">{t("environment")}</Label>
          <select
            id="gplay-mode"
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
            provider="google_play"
            platforms={config.platforms}
            canEdit={canEdit}
          />
        )}

        <ol className="grid min-w-0 gap-4 text-sm">
          <li className="grid min-w-0 gap-1.5">
            <span className="font-medium">{t("setupServiceAccount")}</span>
            <p className="text-xs text-muted-foreground">{t("setupServiceAccountHint")}</p>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" variant="outline">
                <a href={GOOGLE_CLOUD_SHELL_URL} target="_blank" rel="noreferrer">
                  {t("setupOpenCloudShell")}
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  void navigator.clipboard.writeText(script).then(() => setScriptCopied(true));
                }}
              >
                {scriptCopied ? tc("copied") : t("setupCopyScript")}
              </Button>
            </div>
            <details className="min-w-0">
              <summary className="cursor-pointer text-xs text-muted-foreground">
                {t("setupShowScript")}
              </summary>
              <pre className="mt-2 max-h-64 w-0 min-w-full overflow-auto rounded-md bg-muted p-3 font-mono text-xs">
                {script}
              </pre>
              <p className="mt-2 text-xs text-muted-foreground">
                {t("setupManualLinks")}{" "}
                <a
                  className="underline"
                  href={GOOGLE_PLAY_API_LIBRARY_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("setupEnableApi")}
                </a>
                {" · "}
                <a
                  className="underline"
                  href={GOOGLE_SERVICE_ACCOUNTS_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("setupServiceAccounts")}
                </a>
              </p>
            </details>
          </li>
          <li className="grid min-w-0 gap-1.5">
            <span className="font-medium">{t("setupInvite")}</span>
            {serviceAccountEmail ? (
              <CopyField value={serviceAccountEmail} />
            ) : (
              <p className="text-xs text-muted-foreground">{t("setupInviteNoEmail")}</p>
            )}
            <div className="grid gap-1.5 sm:grid-cols-[1fr_auto] sm:items-end">
              <div className="grid gap-1.5">
                <Label
                  htmlFor="gplay-developer"
                  className="text-xs font-normal text-muted-foreground"
                >
                  {t("setupDeveloperId")}
                </Label>
                <Input
                  id="gplay-developer"
                  value={developer}
                  placeholder="https://play.google.com/console/u/0/developers/1234567890123456789/…"
                  onChange={(e) => setDeveloper(e.target.value)}
                />
              </div>
              <Button asChild size="sm" variant="outline">
                <a
                  href={playConsoleUsersUrl(developer) ?? PLAY_CONSOLE_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("setupOpenPlayUsers")}
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t("setupInviteSteps")}</p>
            <ul className="ml-4 list-disc text-xs">
              <li>{t("permissionAppInfo")}</li>
              <li>{t("permissionFinancial")}</li>
              <li>{t("permissionOrders")}</li>
              <li>{t("permissionStorePresence")}</li>
            </ul>
            <p className="text-xs text-muted-foreground">{t("setupInviteDelay")}</p>
          </li>
          <li className="grid min-w-0 gap-1.5">
            <span className="font-medium">{t("setupPaste")}</span>
            <p className="text-xs text-muted-foreground">{t("setupPasteHint")}</p>
          </li>
        </ol>

        <div className="grid gap-1.5">
          <Label htmlFor="gplay-package">{t("packageName")}</Label>
          <Input
            id="gplay-package"
            value={packageName}
            disabled={disabled}
            placeholder="com.example.app"
            onChange={(e) => setPackageName(e.target.value)}
          />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="gplay-sa">
            {t("serviceAccount")}
            {config.hasServiceAccount ? (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {config.serviceAccountEmail
                  ? `(${config.serviceAccountEmail})`
                  : t("savedEncrypted")}
              </span>
            ) : null}
          </Label>
          <Textarea
            id="gplay-sa"
            rows={compact ? 3 : 4}
            value={serviceAccountJson}
            disabled={disabled}
            placeholder='{"type":"service_account","client_email":"...","private_key":"-----BEGIN PRIVATE KEY-----..."}'
            className="font-mono text-xs"
            onChange={(e) => setServiceAccountJson(e.target.value)}
          />
        </div>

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
          {canEdit && config.hasServiceAccount ? (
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
                onClick={() => void handleSync()}
              >
                {t("syncNow")}
              </Button>
            </>
          ) : null}
          {canEdit && !managedByEnv && config.configured ? (
            <ConfirmButton
              label={t("disconnect")}
              title={tc("disconnectTitle", { provider: "Google Play" })}
              description={tc("disconnectHint")}
              confirmLabel={tc("disconnectConfirm", { provider: "Google Play" })}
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
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("billing")}</p>
          <pre className="w-0 min-w-full overflow-x-auto rounded-md bg-muted/50 p-3 font-mono text-xs">
            {PLAY_BILLING_SNIPPET}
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
          {canEdit && !managedByEnv && config.hasWebhookToken ? (
            <div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={pending}
                onClick={() =>
                  void run(() =>
                    saveGooglePlayConfigFn({ data: { enabled, mode, rotateWebhookToken: true } }),
                  )
                }
              >
                {t("rotateToken")}
              </Button>
            </div>
          ) : null}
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
