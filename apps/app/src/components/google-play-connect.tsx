import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Card, CopyField, StatusBadge, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import type { GooglePlayPublicView } from "~/server/billing/google-play-config";
import {
  disconnectGooglePlayFn,
  saveGooglePlayConfigFn,
  testGooglePlayConnectionFn,
} from "~/server/fns/admin";

const PLAY_BILLING_SNIPPET = `// Expo / TypeScript (@betterrewards/expo)
const obfuscatedId = await br.getGooglePlayObfuscatedAccountId(); // clk_... (36 chars)
const referral = await br.getReferral();
const offerId = referral?.mobileOffers?.googlePlayOfferId;
// Android BillingFlowParams.newBuilder()
//   .setObfuscatedAccountId(obfuscatedId)
//   .setProductDetailsParamsList(...matching offerToken for offerId...)`;

export function GooglePlayConnect({
  config,
  canEdit,
  compact = false,
}: {
  config: GooglePlayPublicView;
  canEdit: boolean;
  compact?: boolean;
}) {
  const tc = useTranslations("common");
  const locale = useLocale();
  const isZh = locale.startsWith("zh");
  const { run, pending } = useAction();

  // Default to enabled when configuring for the first time so saving immediately activates it.
  const [enabled, setEnabled] = useState(config.configured ? config.enabled : true);
  const [mode, setMode] = useState<"sandbox" | "live">(config.mode);
  const [packageName, setPackageName] = useState(config.packageName ?? "");
  const [serviceAccountJson, setServiceAccountJson] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);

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
    setTestResult(
      isZh
        ? `Google Play Developer API 鉴权成功：${res.packageName}（${res.mode}）`
        : `Google Play Developer API authenticated for ${res.packageName} (${res.mode})`,
    );
  }

  async function handleDisconnect() {
    setTestResult(null);
    const res = await run(() => disconnectGooglePlayFn());
    if (res?.ok) {
      setPackageName("");
      setServiceAccountJson("");
      setEnabled(true);
    }
  }

  const credentialsForm = (
    <>
      {managedByEnv ? (
        <p className="mb-3 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {isZh
            ? "当前由环境变量 GOOGLE_PLAY_* 接管配置，如需在页面修改请先移除环境变量。"
            : "Managed by GOOGLE_PLAY_* environment variables. Remove them to edit here."}
        </p>
      ) : null}

      <form onSubmit={(e) => void handleSave(e)} className="grid gap-3">
        <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
          <label htmlFor="gplay-enabled" className="font-medium">
            {isZh ? "启用 Google Play 归因" : "Enable Google Play attribution"}
          </label>
          <input
            id="gplay-enabled"
            type="checkbox"
            checked={enabled}
            disabled={disabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="gplay-mode">{isZh ? "运行环境" : "Environment"}</Label>
          <select
            id="gplay-mode"
            value={mode}
            disabled={disabled}
            onChange={(e) => setMode(e.target.value === "live" ? "live" : "sandbox")}
            className="h-9 rounded-md border bg-background px-3 text-sm"
          >
            <option value="sandbox">
              {isZh ? "Sandbox（接收许可测试订单）" : "Sandbox (accept License Testing orders)"}
            </option>
            <option value="live">
              {isZh ? "Production（忽略测试订单）" : "Production (ignore test purchases)"}
            </option>
          </select>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="gplay-package">Android Package Name</Label>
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
            Google Cloud Service Account JSON
            {config.hasServiceAccount ? (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {config.serviceAccountEmail
                  ? `(${config.serviceAccountEmail})`
                  : isZh
                    ? "（已加密保存）"
                    : "(saved encrypted)"}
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
          <Button type="submit" size="sm" disabled={disabled}>
            {tc("save")}
          </Button>
          {canEdit && config.hasServiceAccount ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => void handleTest()}
            >
              {isZh ? "校验 Service Account" : "Verify Service Account"}
            </Button>
          ) : null}
          {canEdit && !managedByEnv && config.hasWebhookToken ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() =>
                void run(() =>
                  saveGooglePlayConfigFn({
                    data: { enabled, mode, rotateWebhookToken: true },
                  }),
                )
              }
            >
              {isZh ? "轮换 Webhook Token" : "Rotate webhook token"}
            </Button>
          ) : null}
          {canEdit && !managedByEnv && config.configured ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => void handleDisconnect()}
            >
              {isZh ? "断开连接" : "Disconnect"}
            </Button>
          ) : null}
        </div>

        {testResult ? (
          <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs">{testResult}</p>
        ) : null}
      </form>
    </>
  );

  const webhookBlock = (
    <div className="grid gap-3 text-sm">
      <div>
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">
          {isZh
            ? "Google Cloud Pub/Sub Push Subscription 端点（保存后自动生成校验 Token）"
            : "Google Cloud Pub/Sub Push Subscription endpoint (verification token is generated on save)"}
        </p>
        <CopyField value={config.webhookUrl} />
      </div>

      {!compact ? (
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">
            {isZh
              ? "Android Play Billing 发起购买时透传 obfuscatedAccountId 并选用 Offer"
              : "Pass obfuscatedAccountId and select Developer-Determined Offer in Play Billing"}
          </p>
          <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">
            {PLAY_BILLING_SNIPPET}
          </pre>
        </div>
      ) : null}
    </div>
  );

  if (compact) {
    return (
      <div className="grid gap-3">
        <div className="rounded-lg border p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="text-sm font-medium">
              {isZh ? "1. 配置 Google Play 凭据与环境" : "1. Google Play credentials & environment"}
            </div>
            <StatusBadge state={config.enabled ? "active" : "paused"} />
          </div>
          {credentialsForm}
        </div>
        <div className="rounded-lg border p-3">
          <div className="mb-1 text-sm font-medium">
            {isZh ? "2. 配置 Cloud Pub/Sub 推送地址" : "2. Set Cloud Pub/Sub push endpoint"}
          </div>
          {webhookBlock}
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card
        title={isZh ? "Google Play 凭据与环境" : "Credentials & environment"}
        actions={<StatusBadge state={config.enabled ? "active" : "paused"} />}
      >
        {credentialsForm}
      </Card>

      <Card title={isZh ? "Pub/Sub 推送地址与 Android 接入" : "Pub/Sub push URL & Android setup"}>
        {webhookBlock}
      </Card>
    </div>
  );
}
