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
import { disconnectBillingProviderFn } from "~/server/fns/providers";

type WebBillingSaveInput = {
  apiKey: string;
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
    default:
      throw new Error(`Unsupported web billing provider: ${String(provider)}`);
  }
}

/**
 * Shared setup panel for the web providers that keep an API key and webhook signing secret
 * (Paddle, Polar, Creem, Dodo Payments), driven by their `WebBillingView` and provider id. The
 * provider's own labels and help text live in its message block.
 */
export function WebBillingConnect({
  provider,
  config,
  events = [],
  canEdit,
  compact = false,
}: {
  provider: WebBillingProvider;
  config: WithPlatforms<WebBillingView>;
  events?: BillingEventSummary[];
  canEdit: boolean;
  compact?: boolean;
}) {
  const tc = useTranslations("common");
  const tl = useTranslations("logs");
  const t = useTranslations("webBilling");
  const tp = useTranslations(provider);
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const { run, pending } = useAction();

  const [apiKey, setApiKey] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [mode, setMode] = useState<"sandbox" | "live">(config.mode);

  const managedByEnv = config.source === "environment";
  const disabled = !canEdit || managedByEnv || pending;
  const providerName = tp("pageTitle");

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await run(
      () =>
        saveProviderConfig(provider, {
          apiKey,
          ...(webhookSecret.trim() ? { webhookSecret } : {}),
          mode,
        }),
      tc("saved"),
    ).then((result) => {
      if (!result) return;
      setApiKey("");
      setWebhookSecret("");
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

        <Field
          label={tp("apiKeyLabel")}
          hint={config.apiKeyConfigured ? t("apiKeyHint") : tp("keyWhere")}
          htmlFor={`${provider}-api-key`}
          required
        >
          <Input
            id={`${provider}-api-key`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            required
            disabled={disabled}
            placeholder={tp("apiKeyPlaceholder")}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
          />
        </Field>

        <div className="grid gap-1.5">
          <label htmlFor={`${provider}-mode`} className="text-sm font-medium">
            {t("mode")}
          </label>
          <select
            id={`${provider}-mode`}
            className={nativeSelectClass}
            value={mode}
            disabled={disabled}
            onChange={(event) => setMode(event.target.value === "live" ? "live" : "sandbox")}
          >
            <option value="sandbox">{t("sandbox")}</option>
            <option value="live">{t("live")}</option>
          </select>
        </div>

        {!config.webhookEndpointManaged ? (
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
            disabled={!canEdit || managedByEnv || !apiKey.trim()}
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
          : config.webhookSecretConfigured
            ? t("webhookConfigured")
            : config.apiKeyConfigured
              ? t("webhookManual", { provider: providerName })
              : t("webhookAuto", { provider: providerName })}
      </p>
      <div className="flex items-center justify-between gap-2 text-sm">
        <span>{config.webhookSecretConfigured ? t("webhookConfigured") : t("webhookMissing")}</span>
        <StatusBadge state={config.webhookSecretConfigured ? "verified" : "pending"} />
      </div>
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
        <ul className="grid gap-1 text-sm sm:grid-cols-2">
          {config.catalog.map((product) => (
            <li key={product.id} className="flex justify-between gap-2">
              <span>{product.name}</span>
              <span className="font-mono text-xs text-muted-foreground">{product.id}</span>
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
