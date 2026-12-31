import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import {
  Card,
  ConfirmButton,
  CopyField,
  Field,
  nativeSelectClass,
  StatusBadge,
  useAction,
} from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import type { BillingEventSummary } from "~/server/billing/events";
import type { WithPlatforms } from "~/server/billing/connector";
import type { WebBillingProvider } from "~/server/billing/web/credentials";
import type { WebBillingView } from "~/server/billing/web/view";
import {
  importCreemCatalogFn,
  saveCreemConfigFn,
  testCreemConnectionFn,
} from "~/server/billing/providers/creem/fns";
import {
  importDodoCatalogFn,
  saveDodoConfigFn,
  testDodoConnectionFn,
} from "~/server/billing/providers/dodo/fns";
import {
  importPaddleCatalogFn,
  savePaddleConfigFn,
  testPaddleConnectionFn,
} from "~/server/billing/providers/paddle/fns";
import {
  importPolarCatalogFn,
  savePolarConfigFn,
  testPolarConnectionFn,
} from "~/server/billing/providers/polar/fns";
import {
  importWaffoCatalogFn,
  saveWaffoConfigFn,
  testWaffoConnectionFn,
} from "~/server/billing/providers/waffo/fns";
import type { WaffoBillingView } from "~/server/billing/providers/waffo/setup";
import { disconnectBillingProviderFn } from "~/server/fns/providers";

type WebBillingSaveInput = {
  /** Empty keeps the saved key. */
  apiKey: string;
  /** Waffo Pancake only: whose key it is, and which of their stores to follow. */
  merchantId?: string;
  storeId?: string;
  webhookSecret?: string | null;
  mode?: "sandbox" | "live";
};

async function saveProviderConfig(provider: WebBillingProvider, input: WebBillingSaveInput) {
  switch (provider) {
    case "paddle":
      return savePaddleConfigFn({ data: input });
    case "polar":
      return savePolarConfigFn({ data: input });
    case "creem":
      return saveCreemConfigFn({ data: input });
    case "dodo":
      return saveDodoConfigFn({ data: input });
    case "waffo":
      return saveWaffoConfigFn({ data: { ...input, merchantId: input.merchantId ?? "" } });
    default:
      throw new Error(`Unsupported web billing provider: ${String(provider)}`);
  }
}

async function testProviderConnection(provider: WebBillingProvider) {
  switch (provider) {
    case "paddle":
      return testPaddleConnectionFn();
    case "polar":
      return testPolarConnectionFn();
    case "creem":
      return testCreemConnectionFn();
    case "dodo":
      return testDodoConnectionFn();
    case "waffo":
      return testWaffoConnectionFn();
    default:
      throw new Error(`Unsupported web billing provider: ${String(provider)}`);
  }
}

async function importProviderCatalog(provider: WebBillingProvider) {
  switch (provider) {
    case "paddle":
      return importPaddleCatalogFn();
    case "polar":
      return importPolarCatalogFn();
    case "creem":
      return importCreemCatalogFn();
    case "dodo":
      return importDodoCatalogFn();
    case "waffo":
      return importWaffoCatalogFn();
    default:
      throw new Error(`Unsupported web billing provider: ${String(provider)}`);
  }
}

/**
 * Shared setup panel for the web providers that keep an API key and webhook signing secret
 * (Paddle, Polar, Creem, Dodo Payments), driven by their `WebBillingView` and provider id. Waffo
 * Pancake signs webhooks with its own key, so it asks for the merchant and store instead of a
 * secret. The provider's own labels and help text live in its message block.
 */
export function WebBillingConnect({
  provider,
  config,
  events = [],
  canEdit,
  compact = false,
}: {
  provider: WebBillingProvider;
  config: WithPlatforms<WebBillingView & Partial<Pick<WaffoBillingView, "account">>>;
  events?: BillingEventSummary[];
  canEdit: boolean;
  compact?: boolean;
}) {
  const tc = useTranslations("common");
  const tl = useTranslations("logs");
  const t = useTranslations("webBilling");
  const tp = useTranslations(provider);
  const tw = useTranslations("waffo");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const { run, pending } = useAction();

  const [apiKey, setApiKey] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");

  // Until they are edited, the fields show what is saved (the store may have been found on save).
  const [account, setAccount] = useState<{
    merchantId?: string;
    storeId?: string;
    mode?: "sandbox" | "live";
  }>({});
  const merchantId = account.merchantId ?? config.account?.merchantId ?? "";
  const storeId = account.storeId ?? config.account?.storeId ?? "";
  const mode = account.mode ?? config.mode;
  // Everyone else's key opens one environment only, so saving it finds out which. Waffo Pancake
  // does not always tell, and then uses the one chosen here.
  const hasSigningSecret = provider !== "waffo";
  const receivesEvents = hasSigningSecret
    ? config.webhookSecretConfigured
    : config.webhookEndpointManaged || config.lastEventAt !== null;

  const managedByEnv = config.source === "environment";
  const disabled = !canEdit || managedByEnv || pending;
  const providerName = tp("pageTitle");

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(
      () =>
        saveProviderConfig(provider, {
          apiKey,
          ...(hasSigningSecret ? {} : { merchantId, storeId, mode }),
          ...(webhookSecret.trim() ? { webhookSecret } : {}),
        }),
      tc("saved"),
    ).then((result) => {
      if (!result) return;
      setApiKey("");
      setWebhookSecret("");
      setAccount({});
    });
  }

  async function handleDisconnect() {
    await run(() => disconnectBillingProviderFn({ data: { provider } }), t("disconnected"));
  }

  const setupForm = (
    <>
      {managedByEnv ? (
        <p className="mb-3 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          {t("managedByEnv", { provider: providerName })}
        </p>
      ) : null}
      {!canEdit ? <p className="mb-3 text-xs text-muted-foreground">{t("ownerOnly")}</p> : null}
      <form onSubmit={(event) => void handleSave(event)} className="grid gap-3">
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="font-medium">{t("statusConnected")}</span>
          <StatusBadge state={config.connected ? "active" : "paused"} />
        </div>
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="font-medium">{t("statusVerified")}</span>
          <StatusBadge state={config.verified ? "verified" : "pending"} />
        </div>
        {hasSigningSecret && config.apiKeyConfigured ? (
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-medium">{t("mode")}</span>
            <span className="text-muted-foreground">{t(config.mode)}</span>
          </div>
        ) : null}

        {hasSigningSecret ? null : (
          <Field
            label={tw("merchantIdLabel")}
            hint={tw("merchantIdHint")}
            htmlFor="waffo-merchant-id"
            required
          >
            <Input
              id="waffo-merchant-id"
              autoComplete="off"
              spellCheck={false}
              required
              disabled={disabled}
              placeholder="MER_…"
              value={merchantId}
              onChange={(event) => setAccount({ ...account, merchantId: event.target.value })}
            />
          </Field>
        )}

        <Field
          label={tp("apiKeyLabel")}
          hint={
            managedByEnv ? undefined : config.apiKeyConfigured ? t("apiKeyHint") : tp("keyWhere")
          }
          htmlFor={`${provider}-api-key`}
          required={!config.apiKeyConfigured}
        >
          <Input
            id={`${provider}-api-key`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            required={!config.apiKeyConfigured}
            disabled={disabled}
            placeholder={tp("apiKeyPlaceholder")}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
          />
        </Field>

        {hasSigningSecret ? null : (
          <>
            <Field label={tw("storeIdLabel")} hint={tw("storeIdHint")} htmlFor="waffo-store-id">
              <Input
                id="waffo-store-id"
                autoComplete="off"
                spellCheck={false}
                disabled={disabled}
                placeholder="STO_…"
                value={storeId}
                onChange={(event) => setAccount({ ...account, storeId: event.target.value })}
              />
            </Field>
            <Field label={t("mode")} hint={tw("modeHint")} htmlFor="waffo-mode">
              <select
                id="waffo-mode"
                className={nativeSelectClass}
                value={mode}
                disabled={disabled}
                onChange={(event) =>
                  setAccount({
                    ...account,
                    mode: event.target.value === "live" ? "live" : "sandbox",
                  })
                }
              >
                <option value="sandbox">{t("sandbox")}</option>
                <option value="live">{t("live")}</option>
              </select>
            </Field>
          </>
        )}

        {hasSigningSecret && !config.webhookEndpointManaged && !managedByEnv ? (
          <details
            className="rounded-md border p-3 text-sm"
            open={config.apiKeyConfigured && !config.webhookSecretConfigured ? true : undefined}
          >
            <summary className="cursor-pointer font-medium">{t("ownWebhook")}</summary>
            <div className="mt-3">
              <Field
                label={tp("webhookSecretLabel")}
                hint={
                  config.webhookSecretConfigured ? t("webhookSecretSaved") : t("webhookSecretHint")
                }
                htmlFor={`${provider}-webhook-secret`}
              >
                <Input
                  id={`${provider}-webhook-secret`}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={disabled}
                  placeholder={tp("webhookSecretPlaceholder")}
                  value={webhookSecret}
                  onChange={(event) => setWebhookSecret(event.target.value)}
                />
              </Field>
            </div>
          </details>
        ) : null}

        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            type="submit"
            size="sm"
            variant={compact ? "outline" : "default"}
            loading={pending}
            disabled={
              !canEdit ||
              managedByEnv ||
              (!apiKey.trim() && !config.apiKeyConfigured) ||
              (!hasSigningSecret && !merchantId.trim())
            }
          >
            {tc("save")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={pending}
            disabled={!config.apiKeyConfigured}
            onClick={() => void run(() => testProviderConnection(provider), t("testOk"))}
          >
            {t("testConnection")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={pending}
            disabled={!config.apiKeyConfigured}
            onClick={() => void run(() => importProviderCatalog(provider), t("catalogImported"))}
          >
            {t("importCatalog")}
          </Button>
          {canEdit && !managedByEnv && config.source === "database" ? (
            <ConfirmButton
              label={t("disconnect")}
              title={tc("disconnectTitle", { provider: providerName })}
              description={tc("disconnectHint")}
              confirmLabel={tc("disconnectConfirm", { provider: providerName })}
              variant="danger"
              loading={pending}
              onConfirm={() => void handleDisconnect()}
            />
          ) : null}
        </div>
      </form>
    </>
  );

  const webhookBlock = (
    <div className="grid gap-3 text-sm">
      <div>
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("webhookUrl")}</p>
        <CopyField value={config.webhookUrl} />
      </div>
      <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
        {config.webhookEndpointManaged
          ? t("webhookManaged")
          : receivesEvents
            ? hasSigningSecret
              ? t("webhookConfigured")
              : tw("webhookReceiving")
            : config.apiKeyConfigured
              ? hasSigningSecret
                ? managedByEnv
                  ? t("webhookManualEnv", {
                      provider: providerName,
                      variable: `${provider.toUpperCase()}_WEBHOOK_SECRET`,
                    })
                  : t("webhookManual", { provider: providerName })
                : tw("webhookManual")
              : t("webhookAuto", { provider: providerName })}
      </p>
      {config.requiredEvents.length > 0 ? (
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("requiredEvents")}</p>
          <div className="flex flex-wrap gap-1.5">
            {config.requiredEvents.map((event) => (
              <code key={event} className="rounded border bg-muted px-2 py-0.5 text-xs">
                {event}
              </code>
            ))}
          </div>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {config.lastEventAt
          ? t("lastEvent", { date: formatDateTime(config.lastEventAt, locale, timeZone) })
          : t("noEvents")}
      </p>
    </div>
  );

  const catalogBlock = (
    <Card title={t("cardCatalog")}>
      {config.catalog.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("catalogEmpty")}</p>
      ) : (
        <ul className="grid grid-cols-1 gap-1 text-sm">
          {config.catalog.map((product) => (
            <li key={product.id} className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate">{product.name}</span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{product.id}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );

  const eventsBlock = (
    <Card title={t("cardEvents")}>
      {events.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("eventsEmpty")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{tc("created")}</TableHead>
              <TableHead>{tl("type")}</TableHead>
              <TableHead>{tl("transaction")}</TableHead>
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
  );

  if (compact) {
    return (
      <div className="grid gap-3">
        <p className="text-xs text-muted-foreground">{tp("help")}</p>
        <div className="border-t pt-4 first:border-t-0 first:pt-0">{setupForm}</div>
        <div className="border-t pt-4 first:border-t-0 first:pt-0">{webhookBlock}</div>
        {config.catalog.length > 0 ? catalogBlock : null}
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">{tp("help")}</p>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t("cardSetup")}>{setupForm}</Card>
        <Card title={t("cardWebhook")}>{webhookBlock}</Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {catalogBlock}
        {eventsBlock}
      </div>
    </div>
  );
}
