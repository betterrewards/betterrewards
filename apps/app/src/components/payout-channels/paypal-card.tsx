import { useState } from "react";
import { useTranslations } from "use-intl";
import {
  Card,
  ConfirmButton,
  CopyField,
  Field,
  nativeSelectClass,
  useAction,
} from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { disconnectPayoutProviderFn, testPayoutProviderFn } from "~/server/fns/providers";
import { savePayPalConfigFn } from "~/server/payout-providers/providers/paypal/fns";
import type { PayPalPublicView } from "~/server/payout-providers/providers/paypal/config";
import type { ProviderConnectionTestResult } from "~/server/payout-providers/types";

export function PayPalChannelCard({
  config,
  isOwner,
}: {
  config: PayPalPublicView;
  isOwner: boolean;
}) {
  const t = useTranslations("payouts");
  const tc = useTranslations("common");
  const { run, pending } = useAction();

  const [enabled, setEnabled] = useState(config.enabled);
  const [mode, setMode] = useState<"sandbox" | "live">(config.mode);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [webhookId, setWebhookId] = useState(config.webhookId ?? "");
  const [testResult, setTestResult] = useState<ProviderConnectionTestResult | null>(null);

  const envManaged = config.source === "environment";

  return (
    <Card
      title="PayPal Payouts API"
      actions={
        <span
          className={`rounded-sm border px-2 py-0.5 text-xs font-medium ${
            config.enabled
              ? "border-success/40 bg-success-soft text-foreground"
              : "text-muted-foreground"
          }`}
        >
          {config.enabled
            ? `${t("channelEnabled")} · ${config.mode.toUpperCase()}`
            : t("channelDisabled")}
        </span>
      }
    >
      <p className="mb-4 text-xs text-muted-foreground">{t("paypalChannelHint")}</p>
      {envManaged ? (
        <p className="mb-3 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {t("managedByEnv")}
        </p>
      ) : null}
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void run(
            () =>
              savePayPalConfigFn({
                data: {
                  enabled,
                  mode,
                  clientId: clientId.trim() || undefined,
                  clientSecret: clientSecret.trim() || undefined,
                  webhookId: webhookId.trim() || null,
                },
              }),
            tc("saved"),
          ).then((res) => {
            if (res?.ok) {
              setClientId("");
              setClientSecret("");
            }
          });
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("modeLabel")} htmlFor="pp-mode">
            <select
              id="pp-mode"
              className={nativeSelectClass}
              disabled={!isOwner || envManaged}
              value={mode}
              onChange={(e) => setMode(e.target.value === "live" ? "live" : "sandbox")}
            >
              <option value="sandbox">{t("modeSandbox")}</option>
              <option value="live">{t("modeLive")}</option>
            </select>
          </Field>
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <input
              type="checkbox"
              disabled={!isOwner || envManaged}
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            {t("enableChannel")}
          </label>
        </div>
        <Field
          label="Client ID"
          hint={
            config.clientIdLast4 ? t("savedEndingWith", { last4: config.clientIdLast4 }) : undefined
          }
          htmlFor="pp-client-id"
        >
          <Input
            id="pp-client-id"
            disabled={!isOwner || envManaged}
            placeholder={config.configured ? "•••••••••••••••• (keep existing)" : "A..."}
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
          />
        </Field>
        <Field label="Client Secret" htmlFor="pp-client-secret">
          <Input
            id="pp-client-secret"
            type="password"
            disabled={!isOwner || envManaged}
            placeholder={config.configured ? "•••••••••••••••• (keep existing)" : "E..."}
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
          />
        </Field>
        <Field label="Webhook ID" hint={t("paypalWebhookHint")} htmlFor="pp-webhook-id">
          <Input
            id="pp-webhook-id"
            disabled={!isOwner || envManaged}
            placeholder="WH-..."
            value={webhookId}
            onChange={(e) => setWebhookId(e.target.value)}
          />
        </Field>
        <Field label={t("webhookUrlLabel")}>
          <CopyField value={config.webhookUrl} />
        </Field>

        {testResult ? (
          <div
            className={`rounded-md border px-3 py-2 text-xs ${
              testResult.ok
                ? "border-success/40 bg-success-soft text-foreground"
                : "border-destructive/40 bg-destructive/5 text-destructive"
            }`}
          >
            {testResult.message}
          </div>
        ) : null}

        {isOwner ? (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" loading={pending} disabled={envManaged}>
                {tc("save")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={pending}
                disabled={!config.configured}
                onClick={() => {
                  void testPayoutProviderFn({ data: { provider: "paypal" } }).then((res) =>
                    setTestResult(res),
                  );
                }}
              >
                {t("testConnection")}
              </Button>
            </div>
            {config.source === "database" ? (
              <ConfirmButton
                label={t("disconnect")}
                title={tc("disconnectTitle", { provider: "PayPal" })}
                description={tc("disconnectPayoutHint")}
                confirmLabel={tc("disconnectConfirm", { provider: "PayPal" })}
                variant="danger"
                loading={pending}
                onConfirm={() =>
                  void run(
                    () => disconnectPayoutProviderFn({ data: { provider: "paypal" } }),
                    t("channelDisconnected"),
                  )
                }
              />
            ) : null}
          </div>
        ) : null}
      </form>
    </Card>
  );
}
