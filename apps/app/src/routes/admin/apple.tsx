import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { AdminIntegrationsTabs } from "~/components/admin-sub-nav";
import { Card, CopyField, Empty, PageHeader, StatusBadge, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import {
  disconnectAppleIapFn,
  getAppleIapSetupFn,
  saveAppleIapConfigFn,
  testAppleIapConnectionFn,
} from "~/server/fns/admin";

export const Route = createFileRoute("/admin/apple")({
  loader: () => getAppleIapSetupFn(),
  component: AppleIapPage,
});

function AppleIapPage() {
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const isZh = locale.startsWith("zh");
  const { config, events, canEdit } = Route.useLoaderData();
  const { run, pending } = useAction();

  const [enabled, setEnabled] = useState(config.enabled);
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
    await run(() =>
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
    );
    setPrivateKeyPem("");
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

  return (
    <>
      <PageHeader
        title={isZh ? "Apple App Store（iOS StoreKit 2）" : "Apple App Store (iOS StoreKit 2)"}
        description={
          isZh
            ? "接收 App Store Server Notifications V2，验证 Apple 根证书 JWS 签名，并通过 StoreKit 2 appAccountToken 自动完成 iOS 首购、续费和退款归因。"
            : "Receive App Store Server Notifications V2, verify Apple Root CA JWS chains, and attribute iOS purchases, renewals, and refunds via StoreKit 2 appAccountToken."
        }
      />
      <AdminIntegrationsTabs />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title={isZh ? "Apple 凭据与环境" : "Credentials & environment"}
          actions={<StatusBadge state={config.enabled ? "active" : "paused"} />}
        >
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
                    {isZh
                      ? "（已加密保存，留空则保持不变）"
                      : "(saved encrypted; leave blank to keep)"}
                  </span>
                ) : null}
              </Label>
              <Textarea
                id="apple-p8"
                rows={4}
                value={privateKeyPem}
                disabled={disabled}
                placeholder="-----BEGIN PRIVATE KEY-----&#10;...&#10;-----END PRIVATE KEY-----"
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
                  onClick={() => void run(() => disconnectAppleIapFn())}
                >
                  {isZh ? "断开连接" : "Disconnect"}
                </Button>
              ) : null}
            </div>

            {testResult ? (
              <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs">{testResult}</p>
            ) : null}
          </form>
        </Card>

        <Card title={isZh ? "Webhook 地址与 iOS 接入" : "Webhook URL & iOS setup"}>
          <div className="grid gap-4 text-sm">
            <div>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">
                {isZh
                  ? "App Store Connect → App 信息 → App Store 服务器通知（Version 2）"
                  : "App Store Connect → App Information → App Store Server Notifications (Version 2)"}
              </p>
              <CopyField value={config.webhookUrl} />
            </div>

            <div>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">
                {isZh
                  ? "iOS StoreKit 2 购买时透传 appAccountToken（无需额外请求服务端）"
                  : "Pass StoreKit 2 appAccountToken at purchase time (zero extra roundtrip)"}
              </p>
              <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">
                {`// Expo / TypeScript (@betterrewards/expo)
const token = await br.getAppleAppAccountToken();
// Pass UUID string into native StoreKit 2 purchase:
// Product.PurchaseOption.appAccountToken(UUID(uuidString: token)!)`}
              </pre>
            </div>
          </div>
        </Card>
      </div>

      <Card title={isZh ? "Apple 通知事件日志" : "Apple notification log"} className="mt-4">
        {events.length === 0 ? (
          <Empty>{tc("none")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tc("created")}</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Transaction</TableHead>
                <TableHead>{tc("status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((event) => (
                <TableRow key={event.id}>
                  <TableCell className="text-xs">
                    {formatDateTime(event.receivedAt, locale, timeZone)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {event.eventType} ({event.environment})
                  </TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">
                    {event.transactionId ?? "—"}
                  </TableCell>
                  <TableCell>
                    <StatusBadge state={event.status} />
                    <span className="ml-2 text-xs text-muted-foreground">
                      {event.error ?? [event.result, event.reason].filter(Boolean).join(": ")}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}
