import { createFileRoute } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { AdminIntegrationsBack } from "~/components/admin-sub-nav";
import { Card, Empty, PageHeader, StatusBadge, useAction } from "~/components/kit";
import { ProviderIcon } from "~/components/provider-icon";
import { StripeConnect } from "~/components/stripe-connect";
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
  getStripeSetupFn,
  importCatalogFn,
} from "~/server/billing/providers/stripe/fns";
import { retryBillingEventFn } from "~/server/fns/providers";

export const Route = createFileRoute("/admin/stripe")({
  loader: () => getStripeSetupFn(),
  component: StripePage,
});

function StripePage() {
  const t = useTranslations("stripe");
  const tc = useTranslations("common");
  const tl = useTranslations("logs");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const { config: data, events } = Route.useLoaderData();
  const { run, pending } = useAction();

  return (
    <>
      <AdminIntegrationsBack />
      <PageHeader
        icon={<ProviderIcon provider="stripe" />}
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
          <StripeConnect
            data={data}
            keyName={
              data.businessName.trim()
                ? `betterrewards (${data.businessName.trim()})`
                : "betterrewards"
            }
          />
        </Card>

        <Card
          title={t("permissions")}
          actions={
            <Button
              size="sm"
              variant="outline"
              loading={pending}
              disabled={!data.apiKeyConfigured}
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
              loading={pending}
              disabled={!data.apiKeyConfigured}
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
        {events.length === 0 ? (
          <Empty>{tc("noEventsYet")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tc("created")}</TableHead>
                <TableHead>{tl("type")}</TableHead>
                <TableHead>{tc("status")}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((event) => (
                <TableRow key={event.id}>
                  <TableCell className="text-xs">
                    {formatDateTime(event.receivedAt, locale, timeZone)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {event.eventType}
                    {event.environment === "Production" ? "" : " (test)"}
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
                        loading={pending}
                        onClick={() =>
                          void run(() =>
                            retryBillingEventFn({ data: { provider: "stripe", id: event.id } }),
                          )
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
