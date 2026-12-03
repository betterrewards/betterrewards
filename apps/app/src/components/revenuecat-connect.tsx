import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { BillingPlatformsPicker } from "~/components/billing-platforms-picker";
import { Card, CopyField, StatusBadge, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import type { RevenueCatPublicView } from "~/server/billing/revenuecat-config";
import { disconnectRevenueCatFn, saveRevenueCatConfigFn } from "~/server/fns/admin";

const REVENUECAT_EXPO_SNIPPET = `// Expo / React Native (@betterrewards/expo + react-native-purchases)
import { Linking } from "react-native";
import * as SecureStore from "expo-secure-store";
import Purchases from "react-native-purchases";
import { BetterRewardsProvider } from "@betterrewards/expo";

export default function App() {
  return (
    <BetterRewardsProvider
      instanceUrl="https://affiliates.yourapp.com"
      linking={Linking}
      storage={SecureStore}
      revenueCat={Purchases}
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
  config: RevenueCatPublicView;
  canEdit: boolean;
  compact?: boolean;
}) {
  const tc = useTranslations("common");
  const locale = useLocale();
  const isZh = locale.startsWith("zh");
  const { run, pending } = useAction();

  // Default to enabled when configuring for the first time so saving immediately generates a secret and activates it.
  const [enabled, setEnabled] = useState(config.configured ? config.enabled : true);
  const [mode, setMode] = useState<"sandbox" | "live">(config.mode);

  const managedByEnv = config.source === "environment";
  const disabled = !canEdit || managedByEnv || pending;

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(
      () =>
        saveRevenueCatConfigFn({
          data: {
            enabled,
            mode,
          },
        }),
      tc("saved"),
    );
  }

  async function handleDisconnect() {
    const res = await run(() => disconnectRevenueCatFn());
    if (res?.ok) {
      setEnabled(true);
    }
  }

  const settingsForm = (
    <>
      {managedByEnv ? (
        <p className="mb-3 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {isZh
            ? "当前由环境变量 REVENUECAT_* 接管配置，如需在页面修改请先移除环境变量。"
            : "Managed by REVENUECAT_* environment variables. Remove them to edit here."}
        </p>
      ) : null}

      <form onSubmit={(e) => void handleSave(e)} className="grid gap-3">
        <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
          <label htmlFor="rc-enabled" className="font-medium">
            {isZh ? "启用 RevenueCat 归因" : "Enable RevenueCat attribution"}
          </label>
          <input
            id="rc-enabled"
            type="checkbox"
            checked={enabled}
            disabled={disabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="rc-mode">{isZh ? "运行环境" : "Environment"}</Label>
          <select
            id="rc-mode"
            value={mode}
            disabled={disabled}
            onChange={(e) => setMode(e.target.value === "live" ? "live" : "sandbox")}
            className="h-9 rounded-md border bg-background px-3 text-sm"
          >
            <option value="sandbox">
              {isZh
                ? "Sandbox（接收 Test Store / 沙盒测试订单）"
                : "Sandbox (accept Test Store & sandbox events)"}
            </option>
            <option value="live">
              {isZh
                ? "Production（仅正式订单，忽略沙盒与 Test Store）"
                : "Production (live orders only; ignore sandbox & Test Store)"}
            </option>
          </select>
        </div>

        <BillingPlatformsPicker
          provider="revenuecat"
          platforms={config.platforms}
          canEdit={canEdit}
        />

        <p className="text-xs text-muted-foreground">
          {isZh
            ? "无需 Apple .p8 或 Google Service Account 密钥——点击保存即可生成专属 Webhook 鉴权 Header，接收上面勾选平台的订阅事件。"
            : "No Apple .p8 key or Google Service Account needed — saving generates a dedicated webhook authorization header for the platforms selected above."}
        </p>

        <div className="flex flex-wrap gap-2 pt-1">
          <Button type="submit" size="sm" disabled={disabled}>
            {config.configured
              ? tc("save")
              : isZh
                ? "启用并生成 Webhook 密钥"
                : "Enable & generate webhook secret"}
          </Button>
          {canEdit && !managedByEnv && config.hasWebhookSecret ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() =>
                void run(
                  () =>
                    saveRevenueCatConfigFn({
                      data: { enabled, mode, rotateWebhookSecret: true },
                    }),
                  tc("saved"),
                )
              }
            >
              {isZh ? "轮换鉴权密钥" : "Rotate auth secret"}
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
      </form>
    </>
  );

  const webhookBlock = (
    <div className="grid gap-3 text-sm">
      <div>
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">
          {isZh
            ? "1. RevenueCat Dashboard → Integrations → Webhooks → Webhook URL"
            : "1. RevenueCat Dashboard → Integrations → Webhooks → Webhook URL"}
        </p>
        <CopyField value={config.webhookUrl} />
      </div>

      <div>
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">
          {isZh
            ? "2. Authorization header value（粘贴到 RevenueCat 的 Authorization header 输入框）"
            : "2. Authorization header value (paste into RevenueCat's Authorization header field)"}
        </p>
        {config.authorizationHeader ? (
          <CopyField value={config.authorizationHeader} />
        ) : (
          <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            {config.hasWebhookSecret
              ? isZh
                ? "仅站点 Owner 可查看鉴权密钥。"
                : "Only instance owners can view the authorization secret."
              : isZh
                ? "请先在左侧点击「启用并生成 Webhook 密钥」。"
                : "Click Enable & generate webhook secret on the left first."}
          </p>
        )}
      </div>

      {!compact ? (
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">
            {isZh
              ? "3. App 端将点击 ID 写入 RevenueCat Subscriber Attribute（betterrewards_referral）"
              : "3. Sync the click ID to RevenueCat Subscriber Attribute (betterrewards_referral)"}
          </p>
          <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">
            {REVENUECAT_EXPO_SNIPPET}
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
              {isZh ? "1. 启用 RevenueCat 并选择环境" : "1. Enable RevenueCat & choose environment"}
            </div>
            <StatusBadge state={config.enabled ? "active" : "paused"} />
          </div>
          {settingsForm}
        </div>
        <div className="rounded-lg border p-3">
          <div className="mb-1 text-sm font-medium">
            {isZh
              ? "2. 复制 Webhook 地址与鉴权 Header"
              : "2. Copy Webhook URL & Authorization header"}
          </div>
          {webhookBlock}
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card
        title={isZh ? "RevenueCat 环境与鉴权" : "Environment & webhook auth"}
        actions={<StatusBadge state={config.enabled ? "active" : "paused"} />}
      >
        {settingsForm}
      </Card>

      <Card title={isZh ? "Webhook 地址与 App 接入" : "Webhook endpoint & SDK setup"}>
        {webhookBlock}
      </Card>
    </div>
  );
}
