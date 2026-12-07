import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { BillingPlatformsPicker } from "~/components/billing-platforms-picker";
import { Card, CopyField, nativeSelectClass, StatusBadge, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import type { AppleIapPublicView } from "~/server/billing/apple-config";
import {
  disconnectAppleIapFn,
  saveAppleIapConfigFn,
  syncAppleIapHistoryFn,
  testAppleIapConnectionFn,
} from "~/server/fns/admin";

const STOREKIT_SNIPPET = `// 1. Before purchase (@betterrewards/expo):
const appAccountToken = await br.getAppleAppAccountToken();
// Pass UUID(uuidString: appAccountToken)! to Product.PurchaseOption.appAccountToken(...)

// 2. Right after purchase / Transaction.updates:
await br.reportConversion({ transactionId: String(transaction.id) });
// Server verifies via Apple Get Transaction Info API (zero client trust).`;

export function AppleIapConnect({
  config,
  canEdit,
  compact = false,
}: {
  config: AppleIapPublicView;
  canEdit: boolean;
  compact?: boolean;
}) {
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const t = useTranslations("appleIap");
  const { run, pending } = useAction();

  // Default to enabled when configuring for the first time so saving immediately activates it.
  const [enabled, setEnabled] = useState(config.configured ? config.enabled : true);
  const [mode, setMode] = useState<"sandbox" | "live">(config.mode);
  const [bundleId, setBundleId] = useState(config.bundleId ?? "");
  const [keyId, setKeyId] = useState(config.keyId ?? "");
  const [issuerId, setIssuerId] = useState(config.issuerId ?? "");
  const [privateKeyPem, setPrivateKeyPem] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);

  const managedByEnv = config.source === "environment";
  const disabled = !canEdit || managedByEnv || pending;

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTestResult(null);
    const res = await run(
      () =>
        saveAppleIapConfigFn({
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
    if (res?.ok) setPrivateKeyPem("");
  }

  async function handleTest() {
    setTestResult(null);
    const res = await run(() => testAppleIapConnectionFn());
    if (!res) return;
    setTestResult(t("authOk", { bundleId: res.bundleId, environment: res.environment }));
  }

  async function handleSyncHistory() {
    setTestResult(null);
    const res = await run(() => syncAppleIapHistoryFn());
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
    const res = await run(() => disconnectAppleIapFn());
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
        <p className="mb-3 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {t("managedByEnv")}
        </p>
      ) : null}

      <form onSubmit={(e) => void handleSave(e)} className="grid gap-3">
        <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
          <label htmlFor="apple-enabled" className="font-medium">
            {t("enable")}
          </label>
          <input
            id="apple-enabled"
            type="checkbox"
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

        <BillingPlatformsPicker
          provider="apple_iap"
          platforms={config.platforms}
          canEdit={canEdit}
        />

        <div className="grid gap-1.5">
          <Label htmlFor="apple-bundle-id">{t("bundleId")}</Label>
          <Input
            id="apple-bundle-id"
            value={bundleId}
            disabled={disabled}
            placeholder="com.example.app"
            onChange={(e) => setBundleId(e.target.value)}
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="apple-key-id">{t("keyId")}</Label>
            <Input
              id="apple-key-id"
              value={keyId}
              disabled={disabled}
              placeholder="HGQ5L79GPT"
              onChange={(e) => setKeyId(e.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="apple-issuer-id">{t("issuerId")}</Label>
            <Input
              id="apple-issuer-id"
              value={issuerId}
              disabled={disabled}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              onChange={(e) => setIssuerId(e.target.value)}
            />
          </div>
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
            rows={compact ? 3 : 4}
            value={privateKeyPem}
            disabled={disabled}
            placeholder={"-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"}
            className="font-mono text-xs"
            onChange={(e) => setPrivateKeyPem(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">{t("privateKeyHint")}</p>
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <Button type="submit" size="sm" disabled={disabled}>
            {tc("save")}
          </Button>
          {canEdit && config.hasPrivateKey ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => void handleTest()}
              >
                {t("verify")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending || !config.enabled}
                onClick={() => void handleSyncHistory()}
              >
                {t("syncHistory")}
              </Button>
            </>
          ) : null}
          {canEdit && !managedByEnv && config.configured ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => void handleDisconnect()}
            >
              {t("disconnect")}
            </Button>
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
          <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs">{testResult}</p>
        ) : null}
      </form>
    </>
  );

  const integrationBlock = (
    <div className="grid gap-3 text-sm">
      <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        {t("integrationIntro")}
      </p>

      <div>
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("endpoint")}</p>
        <CopyField value={config.reportConversionUrl} />
      </div>

      {!compact ? (
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("storekit")}</p>
          <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">
            {STOREKIT_SNIPPET}
          </pre>
        </div>
      ) : null}

      <details className="rounded-md border bg-muted/20 px-3 py-2">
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
        <div className="rounded-lg border p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="text-sm font-medium">{t("step1")}</div>
            <StatusBadge state={config.enabled ? "active" : "paused"} />
          </div>
          {credentialsForm}
        </div>
        <div className="rounded-lg border p-3">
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
