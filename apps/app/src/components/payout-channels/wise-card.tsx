import { useState } from "react";
import { useTranslations } from "use-intl";
import {
  Card,
  ConfirmButton,
  CopyField,
  Field,
  Money,
  nativeSelectClass,
  useAction,
} from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { disconnectPayoutProviderFn, testPayoutProviderFn } from "~/server/fns/providers";
import type { WisePublicView } from "~/server/payout-providers/providers/wise/config";
import {
  generateWiseScaKeyFn,
  saveWiseConfigFn,
} from "~/server/payout-providers/providers/wise/fns";
import type { ProviderConnectionTestResult } from "~/server/payout-providers/types";

export function WiseChannelCard({ config, isOwner }: { config: WisePublicView; isOwner: boolean }) {
  const t = useTranslations("payouts");
  const tc = useTranslations("common");
  const { run, pending } = useAction();

  const [enabled, setEnabled] = useState(config.enabled);
  const [mode, setMode] = useState<"sandbox" | "live">(config.mode);
  const [token, setToken] = useState("");
  const [profileId, setProfileId] = useState(config.profileId ?? "");
  const [sourceCurrency, setSourceCurrency] = useState(config.sourceCurrency ?? "");
  const [publicKey, setPublicKey] = useState(config.scaPublicKeyPem ?? "");
  const [testResult, setTestResult] = useState<ProviderConnectionTestResult | null>(null);

  const envManaged = config.source === "environment";

  return (
    <Card
      title="Wise Business API"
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
      <p className="mb-4 text-xs text-muted-foreground">{t("wiseChannelHint")}</p>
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
              saveWiseConfigFn({
                data: {
                  enabled,
                  mode,
                  apiToken: token.trim() || undefined,
                  profileId: profileId.trim() || null,
                  sourceCurrency: sourceCurrency.trim() || null,
                },
              }),
            tc("saved"),
          ).then((res) => {
            if (res?.ok) setToken("");
          });
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("modeLabel")} htmlFor="wise-mode">
            <select
              id="wise-mode"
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
          label="API Token"
          hint={
            config.apiTokenLast4 ? t("savedEndingWith", { last4: config.apiTokenLast4 }) : undefined
          }
          htmlFor="wise-token"
        >
          <Input
            id="wise-token"
            type="password"
            disabled={!isOwner || envManaged}
            placeholder={config.apiTokenLast4 ? "•••••••••••••••• (keep existing)" : "xxxxxxxx-..."}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Business Profile ID" hint={t("wiseProfileHint")} htmlFor="wise-profile">
            <Input
              id="wise-profile"
              disabled={!isOwner || envManaged}
              placeholder="12345678"
              value={profileId}
              onChange={(e) => setProfileId(e.target.value)}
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
              disabled={!isOwner || envManaged}
              placeholder="USD"
              value={sourceCurrency}
              onChange={(e) => setSourceCurrency(e.target.value)}
            />
          </Field>
        </div>

        <Field label={t("wiseScaKeyLabel")} hint={t("wiseScaKeyHint")}>
          {publicKey ? (
            <div className="grid gap-2">
              <textarea
                readOnly
                rows={4}
                value={publicKey}
                className="w-full rounded-md border bg-muted p-2 font-mono text-xs"
              />
              {isOwner && !envManaged ? (
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    loading={pending}
                    onClick={() => {
                      void run(() => generateWiseScaKeyFn()).then((res) => {
                        if (res) setPublicKey(res.publicKeyPem);
                      });
                    }}
                  >
                    {t("rotateScaKey")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : isOwner && !envManaged ? (
            <div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={pending}
                onClick={() => {
                  void run(() => generateWiseScaKeyFn()).then((res) => {
                    if (res) setPublicKey(res.publicKeyPem);
                  });
                }}
              >
                {t("generateScaKey")}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {config.hasScaKey ? t("scaKeyConfigured") : t("scaKeyMissing")}
            </p>
          )}
        </Field>

        <Field label={t("webhookUrlLabel")}>
          <CopyField value={config.webhookUrl} />
        </Field>

        {testResult ? (
          <div
            className={`grid gap-2 rounded-md border px-3 py-2 text-xs ${
              testResult.ok
                ? "border-success/40 bg-success-soft text-foreground"
                : "border-destructive/40 bg-destructive/5 text-destructive"
            }`}
          >
            <div>{testResult.message}</div>
            {testResult.profiles && testResult.profiles.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground">{t("wiseProfilesFound")}:</span>
                {testResult.profiles.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setProfileId(p.id)}
                    className="cursor-pointer rounded border bg-background px-2 py-0.5 font-mono text-xs hover:bg-muted"
                  >
                    {p.name} ({p.type} · {p.id})
                  </button>
                ))}
              </div>
            ) : null}
            {testResult.balances && testResult.balances.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">{t("wiseBalances")}:</span>
                {testResult.balances.map((b) => (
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
              <Button type="submit" size="sm" loading={pending} disabled={envManaged}>
                {tc("save")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={pending}
                disabled={!config.apiTokenLast4}
                onClick={() => {
                  void testPayoutProviderFn({ data: { provider: "wise" } }).then((res) =>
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
                title={tc("disconnectTitle", { provider: "Wise" })}
                description={tc("disconnectPayoutHint")}
                confirmLabel={tc("disconnectConfirm", { provider: "Wise" })}
                variant="danger"
                loading={pending}
                onConfirm={() =>
                  void run(
                    () => disconnectPayoutProviderFn({ data: { provider: "wise" } }),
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
