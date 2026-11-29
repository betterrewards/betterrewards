import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { BillingPlatformsPicker } from "~/components/billing-platforms-picker";
import { Card, CopyField, StatusBadge, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import type { GooglePlayPublicView } from "~/server/billing/google-play-config";
import {
  disconnectGooglePlayFn,
  saveGooglePlayConfigFn,
  syncGooglePlayFn,
  testGooglePlayConnectionFn,
} from "~/server/fns/admin";

const PLAY_BILLING_SNIPPET = `// 1. Before purchase (@betterrewards/expo):
const obfuscatedId = await br.getGooglePlayObfuscatedAccountId(); // clk_... (36 chars)
// Pass obfuscatedId to BillingFlowParams.newBuilder().setObfuscatedAccountId(obfuscatedId)

// 2. Right after purchase / onPurchasesUpdated:
await br.reportConversion({ purchaseToken: purchase.purchaseToken });
// Server verifies via Google Play subscriptionsv2.get + orders.get (exact paid total).`;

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
  const timeZone = useDisplayTimeZone();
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

  async function handleSync() {
    setTestResult(null);
    const res = await run(() => syncGooglePlayFn());
    if (!res) return;
    if (res.skipped) {
      setTestResult(
        isZh
          ? "Google Play 尚未启用或凭据不完整，无法同步。"
          : "Google Play is not enabled or missing credentials.",
      );
      return;
    }
    setTestResult(
      isZh
        ? `对账完成：拉取退款 ${res.voidedFetched} 条（新处理 ${res.voidedProcessed}），到期订阅核查 ${res.subscriptionsChecked} 条（更新 ${res.subscriptionsUpdated}）${res.failed > 0 ? `，失败 ${res.failed} 条` : ""}。`
        : `Reconciliation complete: ${res.voidedFetched} voided (${res.voidedProcessed} new), ${res.subscriptionsChecked} due subscriptions checked (${res.subscriptionsUpdated} updated)${res.failed > 0 ? `, ${res.failed} failed` : ""}.`,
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

        <BillingPlatformsPicker
          provider="google_play"
          platforms={config.platforms}
          canEdit={canEdit}
        />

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
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => void handleTest()}
              >
                {isZh ? "校验 Service Account" : "Verify Service Account"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending || !config.enabled}
                onClick={() => void handleSync()}
              >
                {isZh ? "立即同步对账" : "Sync now"}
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
              {isZh ? "断开连接" : "Disconnect"}
            </Button>
          ) : null}
        </div>

        {config.lastSyncedAt ? (
          <p className="text-xs text-muted-foreground">
            {isZh ? "上次对账同步：" : "Last reconciliation sync: "}
            {formatDateTime(config.lastSyncedAt, locale, timeZone)}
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
        {isZh
          ? "默认零 Pub/Sub 即用：App 购买后上报 purchaseToken，BetterRewards 立即调用 Google Play subscriptionsv2.get + orders.get 核验真实实付金额（自动区分 $0 试用与首月折扣），后台每 12 小时自动定点查到期续订与 voidedpurchases.list?type=1 退款对账。"
          : "Zero-Pub/Sub by default: your app reports purchaseToken right after purchase, BetterRewards verifies exact buyer-paid totals via subscriptionsv2.get + orders.get ($0 trials lock referrals without earning), and reconciles due renewals + voidedpurchases.list?type=1 refunds every 12 hours."}
      </p>

      <div>
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">
          {isZh
            ? '统一移动端转化上报端点（POST { platform: "android", purchaseToken }）'
            : 'Unified mobile conversion endpoint (POST { platform: "android", purchaseToken })'}
        </p>
        <CopyField value={config.reportConversionUrl} />
      </div>

      {!compact ? (
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">
            {isZh
              ? "Android Play Billing 透传 obfuscatedAccountId，成交后上报 purchaseToken"
              : "Pass obfuscatedAccountId in Play Billing and report purchaseToken"}
          </p>
          <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">
            {PLAY_BILLING_SNIPPET}
          </pre>
        </div>
      ) : null}

      <details className="rounded-md border bg-muted/20 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
          {isZh
            ? "可选：配置 Google Cloud Pub/Sub 实时加速（支持在现有 Topic 上直接新增订阅）"
            : "Optional: Real-time Cloud Pub/Sub push (add a second subscription to your existing Topic)"}
        </summary>
        <div className="mt-2.5 grid gap-2">
          <p className="text-xs text-muted-foreground">
            {isZh
              ? "无需修改 Play Console 里的 Topic。如果你已有 Pub/Sub Topic，只需在 GCP 控制台为同一个 Topic 新增一个 Push Subscription 指向下方 URL，即可实现续费/退款秒级到达。"
              : "No Play Console change needed. If you already have a Pub/Sub Topic, simply add a second Push Subscription on the same Topic pointing to this URL for instant renewal and refund delivery."}
          </p>
          <CopyField value={config.webhookUrl} />
          {canEdit && !managedByEnv && config.hasWebhookToken ? (
            <div>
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
            </div>
          ) : null}
        </div>
      </details>
    </div>
  );

  if (compact) {
    return (
      <div className="grid gap-3">
        <div className="rounded-lg border p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="text-sm font-medium">
              {isZh ? "1. 配置 Google Play Service Account" : "1. Google Play Service Account"}
            </div>
            <StatusBadge state={config.enabled ? "active" : "paused"} />
          </div>
          {credentialsForm}
        </div>
        <div className="rounded-lg border p-3">
          <div className="mb-1 text-sm font-medium">
            {isZh
              ? "2. App 端上报 purchaseToken（零 Pub/Sub 即用）"
              : "2. Report purchaseToken from your app"}
          </div>
          {integrationBlock}
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card
        title={isZh ? "Google Play 凭据与对账" : "Credentials & reconciliation"}
        actions={<StatusBadge state={config.enabled ? "active" : "paused"} />}
      >
        {credentialsForm}
      </Card>

      <Card title={isZh ? "交易上报接口与 Android 接入" : "Purchase API & Android setup"}>
        {integrationBlock}
      </Card>
    </div>
  );
}
