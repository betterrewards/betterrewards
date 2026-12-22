import { createFileRoute } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { AdminIntegrationsBack } from "~/components/admin-sub-nav";
import { AppStoreConnect } from "~/components/app-store-connect";
import { Card, Empty, PageHeader, StatusBadge } from "~/components/kit";
import { ProviderIcon } from "~/components/provider-icon";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import { getAppStoreSetupFn } from "~/server/billing/providers/app-store/fns";

export const Route = createFileRoute("/admin/app-store")({
  loader: () => getAppStoreSetupFn(),
  component: AppStorePage,
});

function AppStorePage() {
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const t = useTranslations("appStore");
  const tl = useTranslations("logs");
  const { config, events, canEdit } = Route.useLoaderData();

  return (
    <>
      <AdminIntegrationsBack />
      <PageHeader
        icon={<ProviderIcon provider="app_store" />}
        title={t("pageTitle")}
        description={t("pageDescription")}
      />

      <AppStoreConnect config={config} canEdit={canEdit} />

      <Card title={t("logTitle")} className="mt-4">
        {events.length === 0 ? (
          <Empty>{tc("noEventsYet")}</Empty>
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
    </>
  );
}
