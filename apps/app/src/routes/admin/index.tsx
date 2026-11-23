import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import {
  Card,
  ChartTabs,
  ClicksChart,
  DailyBars,
  Empty,
  Money,
  Stat,
  StatusBadge,
  useAction,
} from "~/components/kit";
import { SetupChecklist } from "~/components/checklist";
import { Button } from "~/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import {
  formatDate,
  formatDateTime,
  formatMoney,
  percentChange,
  useDisplayTimeZone,
} from "~/lib/format";
import { getOverview, setPartnerStatusFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/")({
  loader: () => getOverview(),
  component: Overview,
});

type Metric = "clicks" | "revenue" | "commission";

function initials(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function Overview() {
  const t = useTranslations("overview");
  const tp = useTranslations("programs");
  const ts = useTranslations("states");
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const data = Route.useLoaderData();
  const { run, pending } = useAction();
  const [metric, setMetric] = useState<Metric>("clicks");

  const primaryCurrency = data.balances[0]?.currency ?? "usd";
  const accrued = (data.balances[0]?.pending ?? 0) + (data.balances[0]?.approved ?? 0);
  const paid = data.balances[0]?.paid ?? 0;
  const conversion =
    data.visits > 0 ? ((data.newReferrals / data.visits) * 100).toFixed(2) : "0.00";

  return (
    <>
      <div className="mb-6">
        <h1 className="text-[clamp(32px,3.4vw,44px)] leading-[1.05] tracking-[-0.01em] text-primary">
          {data.businessName ? t("title", { name: data.businessName }) : t("titleNoName")}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("period", {
            from: formatDate(data.periodFrom, locale, timeZone),
            to: formatDate(data.periodTo, locale, timeZone),
          })}
        </p>
      </div>
      <SetupChecklist steps={data.checklist} scope="admin" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label={t("clicks")}
          value={data.clicks}
          trend={{
            change: percentChange(data.clicks, data.previousClicks),
            label: t("vsPrevious"),
          }}
          hint={t("visits", { count: data.visits })}
        />
        <Stat
          label={t("newReferrals")}
          value={data.newReferrals}
          hint={t("conversion", { rate: `${conversion}%` })}
        />
        <Stat
          label={t("pendingPartners")}
          value={data.pendingPartners}
          hint={t("joinedThisMonth", { count: data.joinedPartners })}
        />
        <Stat
          highlight
          label={t("balances")}
          value={<Money amount={accrued} currency={primaryCurrency} />}
          hint={`${ts("paid")} ${formatMoney(paid, primaryCurrency, locale)}`}
        />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card
          title={t("performance")}
          className="lg:col-span-2"
          actions={
            <ChartTabs
              value={metric}
              onChange={setMetric}
              options={[
                { key: "clicks", label: t("tabClicks") },
                { key: "revenue", label: t("tabRevenue") },
                { key: "commission", label: t("tabCommission") },
              ]}
            />
          }
        >
          {metric === "clicks" ? (
            <ClicksChart data={data.daily} />
          ) : metric === "revenue" ? (
            <DailyBars data={data.revenue} />
          ) : (
            <DailyBars data={data.commission} />
          )}
        </Card>
        <Card
          title={t("applications")}
          actions={
            data.pendingPartners > 0 ? (
              <span className="rounded-full bg-primary px-2 py-0.5 text-[10px] font-bold tracking-wider text-primary-foreground uppercase">
                {t("waiting", { count: data.pendingPartners })}
              </span>
            ) : null
          }
        >
          {data.applications.length === 0 ? (
            <Empty>{t("noApplications")}</Empty>
          ) : (
            <ul className="grid gap-3">
              {data.applications.map((application) => (
                <li
                  key={application.id}
                  className="grid gap-2 border-b border-border pb-3 last:border-0 last:pb-0"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="flex size-8 flex-none items-center justify-center rounded-full bg-primary/10 text-xs font-semibold">
                        {initials(application.name)}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{application.name}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          {application.programName} · {application.email}
                        </div>
                      </div>
                    </div>
                    <span className="flex-none text-xs text-muted-foreground">
                      {formatDate(application.createdAt, locale, timeZone)}
                    </span>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      disabled={pending}
                      onClick={() =>
                        void run(() =>
                          setPartnerStatusFn({
                            data: { id: application.id, status: "approved" },
                          }),
                        )
                      }
                    >
                      {t("approve")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending}
                      onClick={() =>
                        void run(() =>
                          setPartnerStatusFn({
                            data: { id: application.id, status: "rejected" },
                          }),
                        )
                      }
                    >
                      {t("reject")}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card
          title={t("ongoingPrograms")}
          className="lg:col-span-2"
          actions={
            <Link to="/admin/programs" className="text-xs underline underline-offset-4">
              {t("manage")}
            </Link>
          }
        >
          {data.activePrograms.length === 0 ? (
            <Empty>{t("noPrograms")}</Empty>
          ) : (
            <ul className="grid gap-2 text-sm">
              {data.activePrograms.map((program) => (
                <li
                  key={program.id}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-2 last:border-0 last:pb-0"
                >
                  <span className="flex items-center gap-2">
                    <span className="font-medium">{program.name}</span>
                    {program.networkListed ? (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                        {t("listed")}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {program.rateType === "percent"
                      ? `${(program.rateBps ?? 0) / 100}%`
                      : formatMoney(
                          program.rateAmount ?? 0,
                          program.rateCurrency ?? "usd",
                          locale,
                        )}{" "}
                    ·{" "}
                    {program.durationKind === "first_payment"
                      ? tp("firstPayment")
                      : program.durationKind === "lifetime"
                        ? tp("lifetime")
                        : `${program.durationMonths} ${tp("months")}`}{" "}
                    · {t("hold", { days: program.holdDays })}
                  </span>
                </li>
              ))}
            </ul>
          )}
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
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("event")}</TableHead>
                <TableHead>{t("result")}</TableHead>
                <TableHead>{tc("status")}</TableHead>
                <TableHead className="text-right">{t("received")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.recentEvents.map((event) => (
                <TableRow key={event.id}>
                  <TableCell className="font-mono text-xs">{event.type}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {event.result ?? ""} {event.reason ? `(${event.reason})` : ""}
                  </TableCell>
                  <TableCell>
                    <StatusBadge state={event.status} />
                  </TableCell>
                  <TableCell className="text-right text-xs text-muted-foreground">
                    {formatDateTime(event.receivedAt, locale, timeZone)}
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
