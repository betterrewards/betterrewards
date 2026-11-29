import { createFileRoute } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { AdminIntegrationsTabs } from "~/components/admin-sub-nav";
import { AppleIapConnect } from "~/components/apple-iap-connect";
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
import { getAppleIapSetupFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/apple")({
  loader: () => getAppleIapSetupFn(),
  component: AppleIapPage,
});

function AppleIapPage() {
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const isZh = locale.startsWith("zh");
  const { config, events, canEdit } = Route.useLoaderData();

  return (
    <>
      <PageHeader
        title={isZh ? "Apple App Store（iOS StoreKit 2）" : "Apple App Store (iOS StoreKit 2)"}
        description={
          isZh
            ? "主力通过 POST /api/track/apple-transaction 反查 Apple 签名交易实现首购秒级归因，并每 12 小时自动拉取 Apple Get Notification History 对账续费与退款，无需抢占你主后端的 App Store 通知 URL。"
            : "Verify Apple-signed transactions on demand via POST /api/track/apple-transaction for instant attribution, plus twice-daily Get Notification History reconciliation for renewals and refunds — without touching your existing App Store Server Notification URL."
        }
      />
      <AdminIntegrationsTabs />

      <AppleIapConnect config={config} canEdit={canEdit} />

      <Card
        title={isZh ? "Apple 交易与对账事件日志" : "Apple transaction & sync log"}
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
                <TableHead>Transaction</TableHead>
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
