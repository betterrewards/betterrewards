import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { useLocale, useTranslations } from "use-intl";
import { AdminSettingsTabs } from "~/components/admin-sub-nav";
import {
  Card,
  CopyField,
  Empty,
  Field,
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
  getWebhooks,
  revealWebhookSecretFn,
  sendTestWebhookFn,
  setWebhookEndpointEnabledFn,
} from "~/server/fns/admin";

export const Route = createFileRoute("/admin/webhooks")({
  loader: () => getWebhooks(),
  component: WebhooksPage,
});

function WebhooksPage() {
  const t = useTranslations("webhooks");
  const tc = useTranslations("common");
  const tl = useTranslations("logs");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const data = Route.useLoaderData();
  const { run, pending } = useAction();
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [secrets, setSecrets] = useState<Record<string, string>>({});

  return (
    <>
      <PageHeader title={t("title")} description={t("pageDescription")} />
      <AdminSettingsTabs />
      <Card title={t("add")} className="mb-4">
        <form
          className="grid gap-3 md:grid-cols-[2fr_1fr_auto] md:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() =>
              createWebhookEndpointFn({
                data: { url, description: description || null, eventTypes: [] },
              }),
            ).then((id) => {
              if (id) {
                setUrl("");
                setDescription("");
              }
            });
          }}
        >
          <Field label={t("url")}>
            <Input
              type="url"
              required
              placeholder="https://example.com/hooks/rewards"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </Field>
          <Field label={t("description")}>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <Button type="submit" disabled={pending}>
            {tc("create")}
          </Button>
        </form>
        <p className="mt-2 text-xs text-muted-foreground">
          {t("events")}: {data.eventTypes.join(", ")}
        </p>
      </Card>

      <div className="grid gap-4">
        {data.endpoints.map((endpoint) => (
          <Card
            key={endpoint.id}
            title={endpoint.url}
            actions={
              <div className="flex items-center gap-2">
                <StatusBadge state={endpoint.enabled ? "active" : "archived"} />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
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
                  disabled={pending}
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
              </div>
            }
          >
            <p className="text-sm text-muted-foreground">
              {endpoint.description ?? ""} ·{" "}
              {endpoint.eventTypes.length ? endpoint.eventTypes.join(", ") : t("allEvents")}
            </p>
            <div className="mt-3">
              {secrets[endpoint.id] ? (
                <CopyField value={secrets[endpoint.id] ?? ""} />
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void revealWebhookSecretFn({ data: { id: endpoint.id } }).then((secret) =>
                      setSecrets({ ...secrets, [endpoint.id]: secret }),
                    )
                  }
                >
                  {t("revealSecret")}
                </Button>
              )}
            </div>
          </Card>
        ))}
      </div>

      {/* With no endpoint there is nothing to deliver; the form above is the whole page. */}
      {data.endpoints.length === 0 && data.deliveries.length === 0 ? null : (
        <Card title={t("deliveries")} className="mt-4">
          {data.deliveries.length === 0 ? (
            <Empty>{t("noDeliveries")}</Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tc("created")}</TableHead>
                  <TableHead>{tl("event")}</TableHead>
                  <TableHead>{tc("status")}</TableHead>
                  <TableHead className="text-right">{t("attempts")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.deliveries.map((delivery) => (
                  <TableRow key={delivery.id}>
                    <TableCell className="text-xs">
                      {formatDateTime(delivery.createdAt, locale, timeZone)}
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
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
      )}
    </>
  );
}
