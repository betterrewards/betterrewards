import { createFileRoute } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { Card, CopyField, Empty, PageHeader, StatusBadge, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { DOCS } from "~/lib/docs";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import {
  checkStripeFn,
  getStripeSetup,
  importCatalogFn,
  retryStripeEventFn,
} from "~/server/fns/admin";

export const Route = createFileRoute("/admin/stripe")({
  loader: () => getStripeSetup(),
  component: StripePage,
});

function StripePage() {
  const t = useTranslations("stripe");
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const data = Route.useLoaderData();
  const { run, pending } = useAction();

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("guide")}
        actions={
          <Button asChild variant="outline" size="sm">
            <a href={DOCS.productGuide} target="_blank" rel="noreferrer">
              {t("guideLink")}
            </a>
          </Button>
        }
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t("keys")}>
          <ul className="grid gap-2 text-sm">
            <li className="flex justify-between">
              <code>{t("apiKey")}</code>
              <StatusBadge state={data.apiKeyConfigured ? "active" : "failed"} />
            </li>
            <li className="flex justify-between">
              <code>{t("webhookSecret")}</code>
              <StatusBadge state={data.webhookSecretConfigured ? "active" : "failed"} />
            </li>
          </ul>
          <div className="mt-4 text-xs text-muted-foreground">{t("webhookUrl")}</div>
          <CopyField value={data.webhookUrl} />
          <div className="mt-4 text-xs text-muted-foreground">{t("events")}</div>
          <ul className="mt-1 grid gap-0.5 font-mono text-xs">
            {data.requiredEvents.map((event) => (
              <li key={event}>{event}</li>
            ))}
          </ul>
        </Card>

        <Card
          title={t("permissions")}
          actions={
            <Button
              size="sm"
              variant="outline"
              disabled={pending || !data.apiKeyConfigured}
              onClick={() => void run(() => checkStripeFn())}
            >
              {t("check")}
            </Button>
          }
        >
          {data.permissions ? (
            <ul className="grid gap-1 text-sm">
              {Object.entries(data.permissions).map(([key, granted]) => (
                <li key={key} className="flex justify-between">
                  <span className="font-mono text-xs">{key}</span>
                  <StatusBadge state={granted ? "active" : "failed"} />
                </li>
              ))}
            </ul>
          ) : (
            <Empty>{tc("none")}</Empty>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            {t("checkedAt")}: {formatDateTime(data.checkedAt, locale, timeZone)}
          </p>
        </Card>

        <Card
          title={t("catalog")}
          className="lg:col-span-2"
          actions={
            <Button
              size="sm"
              variant="outline"
              disabled={pending || !data.apiKeyConfigured}
              onClick={() => void run(() => importCatalogFn())}
            >
              {t("importCatalog")}
            </Button>
          }
        >
          {data.catalog.length === 0 ? (
            <Empty>{tc("none")}</Empty>
          ) : (
            <ul className="grid gap-1 text-sm sm:grid-cols-2">
              {data.catalog.map((product) => (
                <li key={product.id} className="flex justify-between gap-2">
                  <span>{product.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{product.id}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card title={t("eventLog")} className="mt-4">
        {data.events.length === 0 ? (
          <Empty>{tc("none")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tc("created")}</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>{tc("status")}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.events.map((event) => (
                <TableRow key={event.id}>
                  <TableCell className="text-xs">
                    {formatDateTime(event.receivedAt, locale, timeZone)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {event.type}
                    {event.livemode ? "" : " (test)"}
                  </TableCell>
                  <TableCell>
                    <StatusBadge state={event.status} />
                    <span className="ml-2 text-xs text-muted-foreground">
                      {event.error ?? [event.result, event.reason].filter(Boolean).join(": ")}
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    {event.status === "failed" ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={pending}
                        onClick={() =>
                          void run(() => retryStripeEventFn({ data: { id: event.id } }))
                        }
                      >
                        {t("retry")}
                      </Button>
                    ) : null}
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
