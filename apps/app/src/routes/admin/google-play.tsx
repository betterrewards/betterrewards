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
            ? "通过 Google Cloud Pub/Sub 接收 RTDN 实时通知，调用 Play Developer API v3 核验订阅金额，并通过 obfuscatedAccountId 自动完成 Android 首购、续费与退款归因。"
            : "Receive Google Play Real-Time Developer Notifications (RTDN) via Cloud Pub/Sub, verify subscription prices with Play Developer API v3, and attribute Android orders via obfuscatedAccountId."
        }
      />
      <AdminIntegrationsTabs />

      <GooglePlayConnect config={config} canEdit={canEdit} />

      <Card
        title={isZh ? "Google Play RTDN 事件日志" : "Google Play RTDN event log"}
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
