import { useState } from "react";
import { useTranslations } from "use-intl";
import { Card, CopyField, Field, Money, nativeSelectClass, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import type { PayoutProvidersPublicView } from "~/server/payout-providers/config";
import type { ProviderConnectionTestResult } from "~/server/payout-providers/types";
import {
  disconnectPayoutProviderFn,
  generateWiseScaKeyFn,
  savePayPalProviderFn,
  saveWiseProviderFn,
  testPayoutProviderFn,
} from "~/server/fns/admin";

export function PayoutChannelsPanel({
  providers,
  isOwner,
}: {
  providers: PayoutProvidersPublicView;
  isOwner: boolean;
}) {
  const t = useTranslations("payouts");
  const tp = useTranslations("portal");
  const tc = useTranslations("common");
  const { run, pending } = useAction();

  // PayPal form state
  const [ppEnabled, setPpEnabled] = useState(providers.paypal.enabled);
  const [ppMode, setPpMode] = useState<"sandbox" | "live">(providers.paypal.mode);
  const [ppClientId, setPpClientId] = useState("");
  const [ppClientSecret, setPpClientSecret] = useState("");
  const [ppWebhookId, setPpWebhookId] = useState(providers.paypal.webhookId ?? "");
  const [ppTest, setPpTest] = useState<ProviderConnectionTestResult | null>(null);

  // Wise form state
  const [wiseEnabled, setWiseEnabled] = useState(providers.wise.enabled);
  const [wiseMode, setWiseMode] = useState<"sandbox" | "live">(providers.wise.mode);
  const [wiseToken, setWiseToken] = useState("");
  const [wiseProfileId, setWiseProfileId] = useState(providers.wise.profileId ?? "");
  const [wiseSourceCurrency, setWiseSourceCurrency] = useState(providers.wise.sourceCurrency ?? "");
  const [wisePublicKey, setWisePublicKey] = useState(providers.wise.scaPublicKeyPem ?? "");
  const [wiseTest, setWiseTest] = useState<ProviderConnectionTestResult | null>(null);

  const ppEnvManaged = providers.paypal.source === "environment";
  const wiseEnvManaged = providers.wise.source === "environment";

  return (
    <div className="grid gap-4">
      <Card title={t("channelsOverviewTitle")}>
        <p className="text-sm text-muted-foreground">{t("channelsOverviewHint")}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-medium text-foreground">{t("partnerVisibleMethods")}:</span>
          {providers.availableMethods.map((method) => (
            <span
              key={method}
              className="rounded-full border bg-muted/40 px-2.5 py-0.5 font-medium"
            >
              {tp(`methods.${method}`)}
            </span>
          ))}
        </div>
        {!isOwner ? (
          <p className="mt-3 text-xs text-muted-foreground">{t("channelsOwnerOnly")}</p>
        ) : null}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* PayPal Payouts API */}
        <Card
          title="PayPal Payouts API"
          actions={
            <span
              className={`rounded-full border px-2 py-0.5 text-xs font-medium ${
                providers.paypal.enabled
                  ? "border-chart-3/40 bg-chart-3/10 text-foreground"
                  : "text-muted-foreground"
              }`}
            >
              {providers.paypal.enabled
                ? `${t("channelEnabled")} · ${providers.paypal.mode.toUpperCase()}`
                : t("channelDisabled")}
            </span>
          }
        >
          <p className="mb-4 text-xs text-muted-foreground">{t("paypalChannelHint")}</p>
          {ppEnvManaged ? (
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
                  savePayPalProviderFn({
                    data: {
                      enabled: ppEnabled,
                      mode: ppMode,
                      clientId: ppClientId.trim() || undefined,
                      clientSecret: ppClientSecret.trim() || undefined,
                      webhookId: ppWebhookId.trim() || null,
                    },
                  }),
                tc("saved"),
              ).then((res) => {
                if (res?.ok) {
                  setPpClientId("");
                  setPpClientSecret("");
                }
              });
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("modeLabel")} htmlFor="pp-mode">
                <select
                  id="pp-mode"
                  className={nativeSelectClass}
                  disabled={!isOwner || ppEnvManaged}
                  value={ppMode}
                  onChange={(e) => setPpMode(e.target.value === "live" ? "live" : "sandbox")}
                >
                  <option value="sandbox">{t("modeSandbox")}</option>
                  <option value="live">{t("modeLive")}</option>
                </select>
              </Field>
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <input
                  type="checkbox"
                  disabled={!isOwner || ppEnvManaged}
                  checked={ppEnabled}
                  onChange={(e) => setPpEnabled(e.target.checked)}
                />
                {t("enableChannel")}
              </label>
            </div>
            <Field
              label="Client ID"
              hint={
                providers.paypal.clientIdLast4
                  ? t("savedEndingWith", { last4: providers.paypal.clientIdLast4 })
                  : undefined
              }
              htmlFor="pp-client-id"
            >
              <Input
                id="pp-client-id"
                disabled={!isOwner || ppEnvManaged}
                placeholder={
                  providers.paypal.configured ? "•••••••••••••••• (keep existing)" : "A..."
                }
                value={ppClientId}
                onChange={(e) => setPpClientId(e.target.value)}
              />
            </Field>
            <Field label="Client Secret" htmlFor="pp-client-secret">
              <Input
                id="pp-client-secret"
                type="password"
                disabled={!isOwner || ppEnvManaged}
                placeholder={
                  providers.paypal.configured ? "•••••••••••••••• (keep existing)" : "E..."
                }
                value={ppClientSecret}
                onChange={(e) => setPpClientSecret(e.target.value)}
              />
            </Field>
            <Field label="Webhook ID" hint={t("paypalWebhookHint")} htmlFor="pp-webhook-id">
              <Input
                id="pp-webhook-id"
                disabled={!isOwner || ppEnvManaged}
                placeholder="WH-..."
                value={ppWebhookId}
                onChange={(e) => setPpWebhookId(e.target.value)}
              />
            </Field>
            <Field label={t("webhookUrlLabel")}>
              <CopyField value={providers.paypal.webhookUrl} />
            </Field>

            {ppTest ? (
              <div
                className={`rounded-md border px-3 py-2 text-xs ${
                  ppTest.ok
                    ? "border-chart-3/40 bg-chart-3/10 text-foreground"
                    : "border-destructive/40 bg-destructive/5 text-destructive"
                }`}
              >
                {ppTest.message}
              </div>
            ) : null}

            {isOwner ? (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" size="sm" disabled={pending || ppEnvManaged}>
                    {tc("save")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending || !providers.paypal.configured}
                    onClick={() => {
                      void testPayoutProviderFn({ data: { provider: "paypal" } }).then((res) =>
                        setPpTest(res),
                      );
                    }}
                  >
                    {t("testConnection")}
                  </Button>
                </div>
                {providers.paypal.source === "database" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() =>
                      void run(
                        () => disconnectPayoutProviderFn({ data: { provider: "paypal" } }),
                        t("channelDisconnected"),
                      )
                    }
                  >
                    {t("disconnect")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </form>
        </Card>

        {/* Wise Business API */}
        <Card
          title="Wise Business API"
          actions={
            <span
              className={`rounded-full border px-2 py-0.5 text-xs font-medium ${
                providers.wise.enabled
                  ? "border-chart-3/40 bg-chart-3/10 text-foreground"
                  : "text-muted-foreground"
              }`}
            >
              {providers.wise.enabled
                ? `${t("channelEnabled")} · ${providers.wise.mode.toUpperCase()}`
                : t("channelDisabled")}
            </span>
          }
        >
          <p className="mb-4 text-xs text-muted-foreground">{t("wiseChannelHint")}</p>
          {wiseEnvManaged ? (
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
                  saveWiseProviderFn({
                    data: {
                      enabled: wiseEnabled,
                      mode: wiseMode,
                      apiToken: wiseToken.trim() || undefined,
                      profileId: wiseProfileId.trim() || null,
                      sourceCurrency: wiseSourceCurrency.trim() || null,
                    },
                  }),
                tc("saved"),
              ).then((res) => {
                if (res?.ok) setWiseToken("");
              });
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("modeLabel")} htmlFor="wise-mode">
                <select
                  id="wise-mode"
                  className={nativeSelectClass}
                  disabled={!isOwner || wiseEnvManaged}
                  value={wiseMode}
                  onChange={(e) => setWiseMode(e.target.value === "live" ? "live" : "sandbox")}
                >
                  <option value="sandbox">{t("modeSandbox")}</option>
                  <option value="live">{t("modeLive")}</option>
                </select>
              </Field>
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <input
                  type="checkbox"
                  disabled={!isOwner || wiseEnvManaged}
                  checked={wiseEnabled}
                  onChange={(e) => setWiseEnabled(e.target.checked)}
                />
                {t("enableChannel")}
              </label>
            </div>
            <Field
              label="API Token"
              hint={
                providers.wise.apiTokenLast4
                  ? t("savedEndingWith", { last4: providers.wise.apiTokenLast4 })
                  : undefined
              }
              htmlFor="wise-token"
            >
              <Input
                id="wise-token"
                type="password"
                disabled={!isOwner || wiseEnvManaged}
                placeholder={
                  providers.wise.apiTokenLast4 ? "•••••••••••••••• (keep existing)" : "xxxxxxxx-..."
                }
                value={wiseToken}
                onChange={(e) => setWiseToken(e.target.value)}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Business Profile ID" hint={t("wiseProfileHint")} htmlFor="wise-profile">
                <Input
                  id="wise-profile"
                  disabled={!isOwner || wiseEnvManaged}
                  placeholder="12345678"
                  value={wiseProfileId}
                  onChange={(e) => setWiseProfileId(e.target.value)}
                />
              </Field>
              <Field
                label={t("wiseSourceCurrency")}
                hint={t("wiseSourceCurrencyHint")}
                htmlFor="wise-source-currency"
              >
                <Input
                  id="wise-source-currency"
                  maxLength={3}
                  disabled={!isOwner || wiseEnvManaged}
                  placeholder="USD"
                  value={wiseSourceCurrency}
                  onChange={(e) => setWiseSourceCurrency(e.target.value)}
                />
              </Field>
            </div>

            <Field label={t("wiseScaKeyLabel")} hint={t("wiseScaKeyHint")}>
              {wisePublicKey ? (
                <div className="grid gap-2">
                  <textarea
                    readOnly
                    rows={4}
                    value={wisePublicKey}
                    className="w-full rounded-md border bg-muted p-2 font-mono text-[11px]"
                  />
                  {isOwner && !wiseEnvManaged ? (
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => {
                          void generateWiseScaKeyFn().then((res) =>
                            setWisePublicKey(res.publicKeyPem),
                          );
                        }}
                      >
                        {t("rotateScaKey")}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : isOwner && !wiseEnvManaged ? (
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => {
                      void generateWiseScaKeyFn().then((res) => setWisePublicKey(res.publicKeyPem));
                    }}
                  >
                    {t("generateScaKey")}
                  </Button>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {providers.wise.hasScaKey ? t("scaKeyConfigured") : t("scaKeyMissing")}
                </p>
              )}
            </Field>

            <Field label={t("webhookUrlLabel")}>
              <CopyField value={providers.wise.webhookUrl} />
            </Field>

            {wiseTest ? (
              <div
                className={`grid gap-2 rounded-md border px-3 py-2 text-xs ${
                  wiseTest.ok
                    ? "border-chart-3/40 bg-chart-3/10 text-foreground"
                    : "border-destructive/40 bg-destructive/5 text-destructive"
                }`}
              >
                <div>{wiseTest.message}</div>
                {wiseTest.profiles && wiseTest.profiles.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-muted-foreground">{t("wiseProfilesFound")}:</span>
                    {wiseTest.profiles.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setWiseProfileId(p.id)}
                        className="cursor-pointer rounded border bg-background px-2 py-0.5 font-mono text-[11px] hover:bg-muted"
                      >
                        {p.name} ({p.type} · {p.id})
                      </button>
                    ))}
                  </div>
                ) : null}
                {wiseTest.balances && wiseTest.balances.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-muted-foreground">{t("wiseBalances")}:</span>
                    {wiseTest.balances.map((b) => (
                      <span key={b.currency} className="font-mono font-medium">
                        <Money amount={b.amountMinor} currency={b.currency} />
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {isOwner ? (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" size="sm" disabled={pending || wiseEnvManaged}>
                    {tc("save")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending || !providers.wise.apiTokenLast4}
                    onClick={() => {
                      void testPayoutProviderFn({ data: { provider: "wise" } }).then((res) =>
                        setWiseTest(res),
                      );
                    }}
                  >
                    {t("testConnection")}
                  </Button>
                </div>
                {providers.wise.source === "database" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() =>
                      void run(
                        () => disconnectPayoutProviderFn({ data: { provider: "wise" } }),
                        t("channelDisconnected"),
                      )
                    }
                  >
                    {t("disconnect")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </form>
        </Card>
      </div>
    </div>
  );
}
