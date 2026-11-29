import { createFileRoute } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { AdminIntegrationsTabs } from "~/components/admin-sub-nav";
import { Card, Empty, PageHeader, StatusBadge } from "~/components/kit";
import { RevenueCatConnect } from "~/components/revenuecat-connect";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import { getRevenueCatSetupFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/revenuecat")({
  loader: () => getRevenueCatSetupFn(),
  component: RevenueCatPage,
});

function RevenueCatPage() {
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const isZh = locale.startsWith("zh");
  const { config, events, canEdit } = Route.useLoaderData();

  return (
    <>
      <PageHeader
        title="RevenueCat"
        description={
          isZh
            ? "用一个 Webhook 同时接收 iOS App Store、Google Play、Test Store 等全平台订阅首购、续费与退款事件，通过 betterrewards_referral 属性自动归因推广者佣金。"
            : "Receive unified iOS App Store, Google Play, and Test Store purchase, renewal, and refund events from one RevenueCat webhook, attributed via the betterrewards_referral subscriber attribute."
        }
      />
      <AdminIntegrationsTabs />

      <RevenueCatConnect config={config} canEdit={canEdit} />

      <Card
        title={isZh ? "RevenueCat Webhook 事件日志" : "RevenueCat webhook event log"}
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
