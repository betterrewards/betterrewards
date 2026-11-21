import { createFileRoute } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { Card, ClicksChart, Empty, Money, PageHeader, Stat, StatusBadge } from "~/components/kit";
import { formatDateTime, formatMoney } from "~/lib/format";
import { getOverview } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/")({
  loader: () => getOverview(),
  component: Overview,
});

function Overview() {
  const t = useTranslations("overview");
  const ts = useTranslations("states");
  const locale = useLocale();
  const data = Route.useLoaderData();
  return (
    <>
      <PageHeader title={t("title")} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label={t("clicks")} value={data.clicks} hint={`${t("visits")}: ${data.visits}`} />
        <Stat label={t("newReferrals")} value={data.newReferrals} />
        <Stat label={t("pendingPartners")} value={data.pendingPartners} />
        <Stat
          label={t("balances")}
          value={
            data.balances.length === 0
              ? "—"
              : data.balances.map((b) => (
                  <div key={b.currency} className="text-base">
                    <Money amount={b.pending + b.approved} currency={b.currency} />
                  </div>
                ))
          }
          hint={data.balances
            .map((b) => `${ts("paid")} ${formatMoney(b.paid, b.currency, locale)}`)
            .join(" · ")}
        />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title={t("dailyClicks")} className="lg:col-span-2">
          <ClicksChart data={data.daily} />
        </Card>
        <Card title={t("topReferrers")}>
          {data.referrers.length === 0 ? (
            <Empty>{t("noData")}</Empty>
          ) : (
            <ul className="grid gap-2 text-sm">
              {data.referrers.map((row) => (
                <li key={row.referrerHost ?? "direct"} className="flex justify-between gap-2">
                  <span className="truncate">{row.referrerHost ?? t("direct")}</span>
                  <span className="tabular-nums text-muted-foreground">{row.visits}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <Card title={t("recentEvents")} className="mt-4">
        {data.recentEvents.length === 0 ? (
          <Empty>{t("noData")}</Empty>
        ) : (
          <ul className="divide-y text-sm">
            {data.recentEvents.map((event) => (
              <li key={event.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="font-mono text-xs">{event.type}</span>
                <span className="text-muted-foreground">
                  {event.result ?? ""} {event.reason ? `(${event.reason})` : ""}
                </span>
                <span className="flex items-center gap-2">
                  <StatusBadge state={event.status} />
                  <span className="text-xs text-muted-foreground">
                    {formatDateTime(event.receivedAt, locale)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
