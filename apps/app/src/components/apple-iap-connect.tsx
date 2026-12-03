import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { BillingPlatformsPicker } from "~/components/billing-platforms-picker";
import { Card, CopyField, StatusBadge, useAction } from "~/components/kit";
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
  const isZh = locale.startsWith("zh");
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
    setTestResult(
      isZh
        ? `Apple API 鉴权成功：${res.bundleId}（${res.environment}）`
        : `Apple App Store API authenticated for ${res.bundleId} (${res.environment})`,
    );
  }

  async function handleSyncHistory() {
    setTestResult(null);
    const res = await run(() => syncAppleIapHistoryFn());
    if (!res) return;
    if (res.skipped) {
      setTestResult(
        isZh
          ? "Apple IAP 尚未启用或凭据不完整，无法同步。"
          : "Apple IAP is not enabled or missing credentials.",
      );
      return;
    }
    setTestResult(
      isZh
        ? `历史通知同步完成：拉取 ${res.fetched} 条，新处理 ${res.processed} 条，去重 ${res.duplicates} 条${res.failed > 0 ? `，失败 ${res.failed} 条` : ""}。`
        : `Notification history synced: ${res.fetched} fetched, ${res.processed} processed, ${res.duplicates} duplicate${res.failed > 0 ? `, ${res.failed} failed` : ""}.`,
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
          {isZh
            ? "当前由环境变量 APPLE_IAP_* 接管配置，如需在页面修改请先移除环境变量。"
            : "Managed by APPLE_IAP_* environment variables. Remove them to edit here."}
        </p>
      ) : null}

      <form onSubmit={(e) => void handleSave(e)} className="grid gap-3">
        <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
          <label htmlFor="apple-enabled" className="font-medium">
            {isZh ? "启用 Apple IAP 归因" : "Enable Apple IAP attribution"}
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
          <Label htmlFor="apple-mode">{isZh ? "运行环境" : "Environment"}</Label>
          <select
            id="apple-mode"
            value={mode}
            disabled={disabled}
            onChange={(e) => setMode(e.target.value === "live" ? "live" : "sandbox")}
            className="h-9 rounded-md border bg-background px-3 text-sm"
          >
            <option value="sandbox">Sandbox</option>
            <option value="live">Production (Live)</option>
          </select>
        </div>

        <BillingPlatformsPicker
          provider="apple_iap"
          platforms={config.platforms}
          canEdit={canEdit}
        />

        <div className="grid gap-1.5">
          <Label htmlFor="apple-bundle-id">Bundle ID</Label>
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
            <Label htmlFor="apple-key-id">In-App Purchase Key ID</Label>
            <Input
              id="apple-key-id"
              value={keyId}
              disabled={disabled}
              placeholder="HGQ5L79GPT"
              onChange={(e) => setKeyId(e.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="apple-issuer-id">Issuer ID</Label>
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
            {isZh ? "In-App Purchase 私钥（.p8）" : "In-App Purchase Private Key (.p8)"}
            {config.hasPrivateKey ? (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                {isZh ? "（已加密保存，留空则保持不变）" : "(saved encrypted; leave blank to keep)"}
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
          <p className="text-xs text-muted-foreground">
            {isZh
              ? "即使不监听 Apple Webhook 也需要 .p8：用于签发 JWT 调用 Apple Get Transaction Info（防作弊核验首购）与 Get Notification History（每 12 小时对账续费/退款）。若使用 RevenueCat 则无需 .p8。"
              : "Required even without an Apple webhook: signs JWTs for Get Transaction Info (first-purchase verification) and Get Notification History (12h renewal/refund sync). Not needed if you use RevenueCat."}
          </p>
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
                {isZh ? "校验 API 凭据" : "Verify credentials"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending || !config.enabled}
                onClick={() => void handleSyncHistory()}
              >
                {isZh ? "立即同步历史通知" : "Sync history now"}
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
            {isZh ? "上次历史通知对账：" : "Last history sync: "}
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
          ? "如果你已有主后端的 App Store Server Notification V2 URL，保持不动即可——App 购买后上报 transactionId 秒级核验入账，后台每 12 小时自动调用 Get Notification History 对账续费与退款。如果 App Store Connect 尚未配置过 V2 URL，请展开下方填入 BetterRewards 的 Webhook 地址（Apple 仅在配置了 V2 URL 后才会记录历史通知）。"
          : "Already have a V2 Server Notification URL for your own backend in App Store Connect? Leave it untouched — your app reports transactionId for instant verification and BetterRewards reconciles renewals and refunds every 12 hours via Get Notification History. No V2 URL configured yet? Expand below to use BetterRewards' webhook URL (Apple only populates Notification History once a V2 URL is set)."}
      </p>

      <div>
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">
          {isZh
            ? '统一移动端转化上报端点（POST { platform: "ios", transactionId }，支持首购、续费与退款）'
            : 'Unified mobile conversion endpoint (POST { platform: "ios", transactionId } — purchases, renewals & refunds)'}
        </p>
        <CopyField value={config.reportConversionUrl} />
      </div>

      {!compact ? (
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">
            {isZh
              ? "iOS StoreKit 2 购买时透传 appAccountToken，成交后上报 transactionId"
              : "Pass StoreKit 2 appAccountToken on purchase and report transactionId"}
          </p>
          <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">
            {STOREKIT_SNIPPET}
          </pre>
        </div>
      ) : null}

      <details className="rounded-md border bg-muted/20 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
          {isZh
            ? "可选（或尚未配置 V2 URL 时）：配置 Apple 实时 Webhook V2 地址"
            : "Optional (or if no V2 URL is set yet): Real-time Apple Server Notification V2 URL"}
        </summary>
        <div className="mt-2.5 grid gap-2">
          <p className="text-xs text-muted-foreground">
            {isZh
              ? "无需额外密钥（Apple 使用根证书链签名）。在 App Store Connect → App 信息 → App Store 服务器通知（版本 2）填入下方地址，即可秒级收到续费与退款。"
              : "No extra secret needed (verified via Apple Root CA). Paste this into App Store Connect → App Information → App Store Server Notifications (Version 2) for real-time renewals and refunds."}
          </p>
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
            <div className="text-sm font-medium">
              {isZh ? "1. 配置 Apple .p8 API 凭据" : "1. Apple .p8 API credentials"}
            </div>
            <StatusBadge state={config.enabled ? "active" : "paused"} />
          </div>
          {credentialsForm}
        </div>
        <div className="rounded-lg border p-3">
          <div className="mb-1 text-sm font-medium">
            {isZh ? "2. App 端上报交易（无需改 Webhook）" : "2. Report transactions from your app"}
          </div>
          {integrationBlock}
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card
        title={isZh ? "Apple 凭据与对账" : "Credentials & reconciliation"}
        actions={<StatusBadge state={config.enabled ? "active" : "paused"} />}
      >
        {credentialsForm}
      </Card>

      <Card title={isZh ? "交易上报接口与 iOS 接入" : "Transaction API & iOS setup"}>
        {integrationBlock}
      </Card>
    </div>
  );
}
