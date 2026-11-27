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
  disconnectGooglePlayFn,
  getGooglePlaySetupFn,
  saveGooglePlayConfigFn,
  testGooglePlayConnectionFn,
} from "~/server/fns/admin";

export const Route = createFileRoute("/admin/google-play")({
  loader: () => getGooglePlaySetupFn(),
  component: GooglePlayPage,
});

function GooglePlayPage() {
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const isZh = locale.startsWith("zh");
  const { config, events, canEdit } = Route.useLoaderData();
  const { run, pending } = useAction();

  const [enabled, setEnabled] = useState(config.enabled);
  const [mode, setMode] = useState<"sandbox" | "live">(config.mode);
  const [packageName, setPackageName] = useState(config.packageName ?? "");
  const [serviceAccountJson, setServiceAccountJson] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);

  const managedByEnv = config.source === "environment";
  const disabled = !canEdit || managedByEnv || pending;

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTestResult(null);
    await run(() =>
      saveGooglePlayConfigFn({
        data: {
          enabled,
          mode,
          packageName: packageName.trim() || null,
          ...(serviceAccountJson.trim() ? { serviceAccountJson: serviceAccountJson.trim() } : {}),
        },
      }),
    );
    setServiceAccountJson("");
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

  return (
    <>
      <PageHeader
        title={isZh ? "Google Play Billing（Android）" : "Google Play Billing (Android)"}
        description={
          isZh
            ? "通过 Google Cloud Pub/Sub 接收 RTDN 实时通知，调用 Play Developer API v3 核验订阅金额，并通过 obfuscatedAccountId 自动完成 Android 首购、续费与退款归因。"
            : "Receive Google Play Real-Time Developer Notifications (RTDN) via Cloud Pub/Sub, verify subscription prices with Play Developer API v3, and attribute Android orders via obfuscatedAccountId."
        }
      />
      <AdminIntegrationsTabs />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title={isZh ? "Google Play 凭据与环境" : "Credentials & environment"}
          actions={<StatusBadge state={config.enabled ? "active" : "paused"} />}
        >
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
                {isZh ? "Google Cloud Service Account JSON" : "Google Cloud Service Account JSON"}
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
                rows={4}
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
                  onClick={() => void run(() => disconnectGooglePlayFn())}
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

        <Card title={isZh ? "Pub/Sub 推送地址与 Android 接入" : "Pub/Sub push URL & Android setup"}>
          <div className="grid gap-4 text-sm">
            <div>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">
                {isZh
                  ? "Google Cloud Pub/Sub Push Subscription 端点（已包含校验 Token）"
                  : "Google Cloud Pub/Sub Push Subscription endpoint (includes verification token)"}
              </p>
              <CopyField value={config.webhookUrl} />
            </div>

            <div>
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">
                {isZh
                  ? "Android Play Billing 发起购买时透传 obfuscatedAccountId 并选用 Offer"
                  : "Pass obfuscatedAccountId and select Developer-Determined Offer in Play Billing"}
              </p>
              <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">
                {`// Expo / TypeScript (@betterrewards/expo)
const obfuscatedId = await br.getGooglePlayObfuscatedAccountId(); // clk_... (36 chars)
const referral = await br.getReferral();
const offerId = referral?.mobileOffers?.googlePlayOfferId;
// Android BillingFlowParams.newBuilder()
//   .setObfuscatedAccountId(obfuscatedId)
//   .setProductDetailsParamsList(...matching offerToken for offerId...)`}
              </pre>
            </div>
          </div>
        </Card>
      </div>

      <Card
        title={isZh ? "Google Play RTDN 事件日志" : "Google Play RTDN event log"}
        className="mt-4"
      >
        {events.length === 0 ? (
          <Empty>{tc("none")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tc("created")}</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Order</TableHead>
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
