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
            ? "接收 App Store Server Notifications V2，验证 Apple 根证书 JWS 签名，并通过 StoreKit 2 appAccountToken 自动完成 iOS 首购、续费和退款归因。"
            : "Receive App Store Server Notifications V2, verify Apple Root CA JWS chains, and attribute iOS purchases, renewals, and refunds via StoreKit 2 appAccountToken."
        }
      />
      <AdminIntegrationsTabs />

      <AppleIapConnect config={config} canEdit={canEdit} />

      <Card title={isZh ? "Apple 通知事件日志" : "Apple notification log"} className="mt-4">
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
