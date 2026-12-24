import type { OutboundEventType } from "@betterrewards/core";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { useLocale, useTranslations } from "use-intl";
import { AdminSettingsTabs } from "~/components/admin-sub-nav";
import {
  Card,
  ConfirmButton,
  CopyField,
  Empty,
  Field,
  nativeSelectClass,
  PageHeader,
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
import {
  createWebhookEndpointFn,
  deleteWebhookEndpointFn,
  getWebhooks,
  revealWebhookSecretFn,
  sendTestWebhookFn,
  setWebhookEndpointEnabledFn,
} from "~/server/fns/admin";

export const Route = createFileRoute("/admin/webhooks")({
  loader: () => getWebhooks(),
  component: WebhooksPage,
});

type EndpointKind = "webhook" | "slack" | "discord";

function WebhooksPage() {
  const t = useTranslations("webhooks");
  const tc = useTranslations("common");
  const tl = useTranslations("logs");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const data = Route.useLoaderData();
  const { run, pending } = useAction();
  const [kind, setKind] = useState<EndpointKind>("webhook");
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [selectedEvents, setSelectedEvents] = useState<OutboundEventType[]>([]);
  const [secrets, setSecrets] = useState<Record<string, string>>({});

  const chatTypes = new Set<string>(data.chatEventTypes);
  const visibleEventTypes =
    kind === "webhook" ? data.eventTypes : data.eventTypes.filter((type) => chatTypes.has(type));
  const selectedCount = selectedEvents.filter((type) => visibleEventTypes.includes(type)).length;
  const eventHelp: Record<string, string> = {
    "commission.created": t("eventCommissionCreated"),
    "commission.reversed": t("eventCommissionReversed"),
    "partner.applied": t("eventPartnerApplied"),
    "partner.flagged": t("eventPartnerFlagged"),
    "payout.confirmed": t("eventPayoutConfirmed"),
    "instance.updated": t("eventInstanceUpdated"),
    "program.updated": t("eventProgramUpdated"),
    "partner.updated": t("eventPartnerUpdated"),
  };
  const kindLabel = (value: string) =>
    value === "slack" ? t("kindSlack") : value === "discord" ? t("kindDiscord") : t("kindWebhook");
  const urlPlaceholder =
    kind === "slack"
      ? "https://hooks.slack.com/services/T00000000/B00000000/…"
      : kind === "discord"
        ? "https://discord.com/api/webhooks/…"
        : "https://example.com/hooks/rewards";
  const endpointsById = new Map(data.endpoints.map((endpoint) => [endpoint.id, endpoint]));

  const toggleEvent = (type: OutboundEventType, checked: boolean) =>
    setSelectedEvents((current) =>
      checked ? [...current, type] : current.filter((item) => item !== type),
    );

  return (
    <>
      <PageHeader title={t("title")} description={t("pageDescription")} />
      <AdminSettingsTabs />
      <Card title={t("add")} className="mb-4">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() =>
              createWebhookEndpointFn({
                data: {
                  url,
                  description: description || null,
                  eventTypes: selectedEvents.filter((type) =>
                    kind === "webhook" ? true : chatTypes.has(type),
                  ),
                  kind,
                },
              }),
            ).then((id) => {
              if (id) {
                setUrl("");
                setDescription("");
                setSelectedEvents([]);
              }
            });
          }}
        >
          <div className="grid gap-3 md:grid-cols-[1fr_2fr_1fr]">
            <Field label={t("kind")} htmlFor="destination-kind">
              <select
                id="destination-kind"
                className={nativeSelectClass}
                value={kind}
                onChange={(e) => {
                  const value = e.target.value;
                  setKind(value === "slack" || value === "discord" ? value : "webhook");
                }}
              >
                <option value="webhook">{t("kindWebhook")}</option>
                <option value="slack">{t("kindSlack")}</option>
                <option value="discord">{t("kindDiscord")}</option>
              </select>
            </Field>
            <Field
              label={t("url")}
              htmlFor="destination-url"
              hint={
                kind === "slack"
                  ? t("slackUrlHint")
                  : kind === "discord"
                    ? t("discordUrlHint")
                    : undefined
              }
            >
              <Input
                id="destination-url"
                type="url"
                required
                placeholder={urlPlaceholder}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </Field>
            <Field label={t("description")} htmlFor="destination-description">
              <Input
                id="destination-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
          </div>

          <fieldset className="grid content-start gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">{t("events")}</legend>
            <div className="grid gap-2">
              {visibleEventTypes.map((type) => (
                <label
                  key={type}
                  className="grid grid-cols-[auto_1fr] items-center gap-x-2.5 text-sm sm:grid-cols-[auto_10rem_1fr]"
                >
                  <input
                    type="checkbox"
                    checked={selectedEvents.includes(type)}
                    onChange={(e) => toggleEvent(type, e.target.checked)}
                  />
                  <code className="font-mono text-xs">{type}</code>
                  <span className="col-start-2 text-muted-foreground sm:col-start-3">
                    {eventHelp[type]}
                  </span>
                </label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              {selectedCount === 0
                ? t("eventsHint")
                : t("selectedEvents", { count: selectedCount })}
            </p>
          </fieldset>

          <div className="flex justify-end">
            <Button type="submit" loading={pending}>
              {tc("create")}
            </Button>
          </div>
        </form>
      </Card>

      {data.endpoints.length === 0 ? <Empty>{t("noDestinations")}</Empty> : null}

      <div className="grid gap-4">
        {data.endpoints.map((endpoint) => (
          <Card
            key={endpoint.id}
            title={endpoint.url}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge state={endpoint.enabled ? "active" : "archived"} />
                <Button
                  size="sm"
                  variant="outline"
                  loading={pending}
                  onClick={() =>
                    void run(() => sendTestWebhookFn({ data: { id: endpoint.id } })).then(
                      (result) => {
                        if (!result) return;
                        if (result.ok) {
                          toast.success(
                            t("testSucceeded", { status: String(result.status ?? 200) }),
                          );
                        } else {
                          toast.error(t("testFailed"), {
                            description: result.error ?? undefined,
                          });
                        }
                      },
                    )
                  }
                >
                  {t("sendTest")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  loading={pending}
                  onClick={() =>
                    void run(() =>
                      setWebhookEndpointEnabledFn({
                        data: { id: endpoint.id, enabled: !endpoint.enabled },
                      }),
                    )
                  }
                >
                  {endpoint.enabled ? t("disable") : t("enable")}
                </Button>
                <ConfirmButton
                  label={t("delete")}
                  title={t("deleteTitle")}
                  description={t("deleteHint")}
                  confirmLabel={t("deleteConfirm")}
                  variant="danger"
                  loading={pending}
                  onConfirm={() =>
                    void run(() => deleteWebhookEndpointFn({ data: { id: endpoint.id } }))
                  }
                />
              </div>
            }
          >
            <p className="text-sm break-words text-muted-foreground">
              {kindLabel(endpoint.kind)}
              {endpoint.description ? ` · ${endpoint.description}` : ""} ·{" "}
              {endpoint.eventTypes.length
                ? endpoint.eventTypes.join(", ")
                : endpoint.kind === "webhook"
                  ? t("allEvents")
                  : t("allChatEvents")}
            </p>
            {endpoint.kind === "webhook" ? (
              <div className="mt-3">
                {secrets[endpoint.id] ? (
                  <CopyField value={secrets[endpoint.id] ?? ""} />
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void run(() => revealWebhookSecretFn({ data: { id: endpoint.id } })).then(
                        (secret) => {
                          if (secret) setSecrets({ ...secrets, [endpoint.id]: secret });
                        },
                      )
                    }
                  >
                    {t("revealSecret")}
                  </Button>
                )}
              </div>
            ) : null}
          </Card>
        ))}
      </div>

      {/* With no destination there is nothing to deliver; the form above is the whole page. */}
      {data.endpoints.length === 0 && data.deliveries.length === 0 ? null : (
        <Card title={t("deliveries")} className="mt-4">
          {data.deliveries.length === 0 ? (
            <Empty>{t("noDeliveries")}</Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tc("created")}</TableHead>
                  <TableHead>{t("kind")}</TableHead>
                  <TableHead>{tl("event")}</TableHead>
                  <TableHead>{tc("status")}</TableHead>
                  <TableHead className="text-right">{t("attempts")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.deliveries.map((delivery) => {
                  const endpoint = endpointsById.get(delivery.endpointId);
                  return (
                    <TableRow key={delivery.id}>
                      <TableCell className="text-xs whitespace-nowrap">
                        {formatDateTime(delivery.createdAt, locale, timeZone)}
                      </TableCell>
                      <TableCell className="text-xs whitespace-nowrap">
                        {endpoint ? kindLabel(endpoint.kind) : "—"}
                      </TableCell>
                      <TableCell className="font-mono text-xs">{delivery.eventType}</TableCell>
                      <TableCell>
                        <StatusBadge state={delivery.status} />
                        {delivery.lastError ? (
                          <span className="ml-2 text-xs text-muted-foreground">
                            {delivery.lastError}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{delivery.attempts}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </Card>
      )}
    </>
  );
}
