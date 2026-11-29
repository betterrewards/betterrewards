import { createFileRoute } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { AdminIntegrationsTabs } from "~/components/admin-sub-nav";
import { GooglePlayConnect } from "~/components/google-play-connect";
import { Card, Empty, PageHeader, StatusBadge } from "~/components/kit";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import { getGooglePlaySetupFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/google-play")({
  loader: () => getGooglePlaySetupFn(),
  component: GooglePlayPage,
});

function GooglePlayPage() {
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const isZh = locale.startsWith("zh");
  const { config, events, canEdit } = Route.useLoaderData();

  return (
    <>
      <PageHeader
        title={isZh ? "Google Play Billing（Android）" : "Google Play Billing (Android)"}
        description={
          isZh
            ? "主力通过 POST /api/track/mobile-purchase 反查 Google Play Developer API（subscriptionsv2.get + orders.get）核验真实实付金额，后台每 12 小时自动定点对账到期续订与退款，可选接入 Cloud Pub/Sub 实时加速。"
            : "Verify Android purchases on demand via POST /api/track/mobile-purchase (subscriptionsv2.get + orders.get for exact paid totals) with twice-daily renewal and voided-purchase reconciliation, plus optional Cloud Pub/Sub real-time push."
        }
      />
      <AdminIntegrationsTabs />

      <GooglePlayConnect config={config} canEdit={canEdit} />

      <Card
        title={isZh ? "Google Play 交易与对账事件日志" : "Google Play transaction & sync log"}
        className="mt-4"
      >
        {events.length === 0 ? (
          <Empty>{tc("none")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tc("created")}</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Order</TableHead>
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
