import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Card, CopyField, StatusBadge, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import type { AppleIapPublicView } from "~/server/billing/apple-config";
import {
  disconnectAppleIapFn,
  saveAppleIapConfigFn,
  testAppleIapConnectionFn,
} from "~/server/fns/admin";

const STOREKIT_SNIPPET = `// Expo / TypeScript (@betterrewards/expo)
const token = await br.getAppleAppAccountToken();
// Pass UUID string into native StoreKit 2 purchase:
// Product.PurchaseOption.appAccountToken(UUID(uuidString: token)!)`;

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

  async function handleTest(sendTestNotification: boolean) {
    setTestResult(null);
    const res = await run(() => testAppleIapConnectionFn({ data: { sendTestNotification } }));
    if (!res) return;
    if (res.testNotificationToken) {
      setTestResult(
        isZh
          ? `Apple API 鉴权成功（${res.environment}），已触发真实 TEST 通知：${res.testNotificationToken}`
          : `Authenticated (${res.environment}). Triggered TEST notification: ${res.testNotificationToken}`,
      );
    } else if (res.testNotificationError) {
      setTestResult(
        isZh
          ? `Apple API 鉴权成功（${res.environment}），但触发 TEST 通知失败：${res.testNotificationError}`
          : `Authenticated (${res.environment}), TEST notification error: ${res.testNotificationError}`,
      );
    } else {
      setTestResult(
        isZh
          ? `Apple API 鉴权成功：${res.bundleId}（${res.environment}）`
          : `Apple App Store API authenticated for ${res.bundleId} (${res.environment})`,
      );
    }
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
                onClick={() => void handleTest(false)}
              >
                {isZh ? "校验 API 凭据" : "Verify credentials"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => void handleTest(true)}
              >
                {isZh ? "发送 Apple 测试通知" : "Send Apple TEST webhook"}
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
            ? "App Store Connect → App 信息 → App Store 服务器通知（Version 2）"
            : "App Store Connect → App Information → App Store Server Notifications (Version 2)"}
        </p>
        <CopyField value={config.webhookUrl} />
      </div>

      {!compact ? (
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">
            {isZh
              ? "iOS StoreKit 2 购买时透传 appAccountToken（无需额外请求服务端）"
              : "Pass StoreKit 2 appAccountToken at purchase time (zero extra roundtrip)"}
          </p>
          <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">
            {STOREKIT_SNIPPET}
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
              {isZh ? "1. 配置 Apple 凭据与环境" : "1. Apple credentials & environment"}
            </div>
            <StatusBadge state={config.enabled ? "active" : "paused"} />
          </div>
          {credentialsForm}
        </div>
        <div className="rounded-lg border p-3">
          <div className="mb-1 text-sm font-medium">
            {isZh
              ? "2. 填入 App Store 服务器通知地址"
              : "2. Set App Store Server Notifications URL"}
          </div>
          {webhookBlock}
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card
        title={isZh ? "Apple 凭据与环境" : "Credentials & environment"}
        actions={<StatusBadge state={config.enabled ? "active" : "paused"} />}
      >
        {credentialsForm}
      </Card>

      <Card title={isZh ? "Webhook 地址与 iOS 接入" : "Webhook URL & iOS setup"}>
        {webhookBlock}
      </Card>
    </div>
  );
}
