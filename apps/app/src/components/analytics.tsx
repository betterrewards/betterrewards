import { OTHER_CLICK_SOURCES } from "@betterrewards/core";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import {
  Card,
  ChartTabs,
  ClicksChart,
  Empty,
  MoneyTotal,
  FilterBar,
  filterSelectClass,
  ReportCurrencyNote,
  Stat,
  unconvertedText,
} from "~/components/kit";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatConversion, formatDate, formatMoney } from "~/lib/format";
import type { ReportCurrencyLabel } from "~/server/services/exchange-rates";

type Money = { currency: string; revenue: number; commission: number };
type Total = {
  currency: string;
  amount: number;
  unconverted: { currency: string; amount: number }[];
};
type Counters = {
  clicks: number;
  visits: number;
  /** Referred users the app or the site identified, and those who signed up. */
  users: number;
  signups: number;
  customers: number;
  /** Customers who came through a link: the conversion rate's numerator. */
  linkCustomers: number;
  conversions: number;
  /** Per currency, as paid. */
  money: Money[];
  /** In the report currency. */
  total: { revenue: Total; commission: Total };
};
type Report = {
  from: Date | string;
  to: Date | string;
  reportCurrency: ReportCurrencyLabel;
  totals: Counters;
  daily: { day: string; clicks: number; visits: number }[];
  byProgram: (Counters & { id: string; name: string })[];
  byPartner: (Counters & { id: string; name: string; programName: string })[];
  referrers: { referrerHost: string | null; visits: number }[];
  channels: { channel: string; clicks: number; visits: number }[];
};

const RANGES = [7, 30, 90] as const;

/** Time range and program filters. */
export function AnalyticsFilters(props: {
  days: number;
  program: string | undefined;
  programs: { id: string; name: string }[];
  onChange: (next: { days: 7 | 30 | 90; program: string | undefined }) => void;
}) {
  const t = useTranslations("analytics");
  return (
    <FilterBar>
      <div
        role="group"
        aria-label={t("range")}
        className="inline-flex gap-1 rounded-md bg-muted p-1"
      >
        {RANGES.map((days) => (
          <button
            key={days}
            type="button"
            aria-pressed={props.days === days}
            onClick={() => props.onChange({ days, program: props.program })}
            className="cursor-pointer rounded-sm px-3 py-1 text-xs font-medium aria-pressed:bg-card aria-pressed:ring-1 aria-pressed:ring-border"
          >
            {t("days", { days })}
          </button>
        ))}
      </div>
      {props.programs.length > 1 ? (
        <select
          aria-label={t("program")}
          className={filterSelectClass}
          value={props.program ?? ""}
          onChange={(event) => {
            const days = RANGES.find((value) => value === props.days) ?? 30;
            props.onChange({ days, program: event.target.value || undefined });
          }}
        >
          <option value="">{t("allPrograms")}</option>
          {props.programs.map((program) => (
            <option key={program.id} value={program.id}>
              {program.name}
            </option>
          ))}
        </select>
      ) : null}
    </FilterBar>
  );
}

/** The report-currency total, then whatever it could not convert. */
function moneyText(row: Counters, field: "revenue" | "commission", locale: string) {
  if (row.money.length === 0) return "—";
  const total = row.total[field];
  return [formatMoney(total.amount, total.currency, locale), unconvertedText(total, locale)]
    .filter(Boolean)
    .join(" ");
}

/** The amounts as paid, in their own currencies (shown on hover). */
function paidText(row: Counters, field: "revenue" | "commission", locale: string) {
  return row.money.map((money) => formatMoney(money[field], money.currency, locale)).join(" · ");
}

type BreakdownRow = Counters & { id: string; name: string; programName?: string };

/**
 * One table for the per-program and per-partner numbers. Owners switch between the two; with a
 * single program only partners are worth listing, and partners only ever see their programs.
 */
function Breakdown(props: {
  byProgram: BreakdownRow[];
  byPartner: BreakdownRow[] | null;
  /** False when nothing identifies users: their columns would be zero throughout. */
  showUsers: boolean;
}) {
  const t = useTranslations("analytics");
  const locale = useLocale();
  const canSwitch = props.byPartner !== null && props.byProgram.length > 1;
  const [view, setView] = useState<"partner" | "program">("partner");
  const showing = props.byPartner === null ? "program" : canSwitch ? view : "partner";
  const rows = showing === "program" ? props.byProgram : (props.byPartner ?? []);
  return (
    <Card
      title={t(showing === "program" ? "byProgram" : "byPartner")}
      className="mt-4"
      actions={
        canSwitch ? (
          <ChartTabs
            value={view}
            onChange={setView}
            options={[
              { key: "partner", label: t("partners") },
              { key: "program", label: t("programs") },
            ]}
          />
        ) : null
      }
    >
      {rows.length === 0 ? (
        <Empty>{t("noData")}</Empty>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("name")}</TableHead>
              <TableHead className="text-right">{t("clicks")}</TableHead>
              {props.showUsers ? (
                <>
                  <TableHead className="text-right">{t("users")}</TableHead>
                  <TableHead className="text-right">{t("signups")}</TableHead>
                </>
              ) : null}
              <TableHead className="text-right">{t("customers")}</TableHead>
              <TableHead className="text-right">{t("conversionRate")}</TableHead>
              <TableHead className="text-right">{t("revenue")}</TableHead>
              <TableHead className="text-right">{t("commission")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <div className="font-medium">{row.name}</div>
                  {row.programName ? (
                    <div className="text-xs text-muted-foreground">{row.programName}</div>
                  ) : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">{row.clicks}</TableCell>
                {props.showUsers ? (
                  <>
                    <TableCell className="text-right tabular-nums">{row.users}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.signups}</TableCell>
                  </>
                ) : null}
                <TableCell className="text-right tabular-nums">{row.customers}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatConversion(row.linkCustomers, row.visits)}
                </TableCell>
                <TableCell
                  className="text-right tabular-nums"
                  title={paidText(row, "revenue", locale)}
                >
                  {moneyText(row, "revenue", locale)}
                </TableCell>
                <TableCell
                  className="text-right tabular-nums"
                  title={paidText(row, "commission", locale)}
                >
                  {moneyText(row, "commission", locale)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

/** The report body shared by the admin and portal analytics pages. */
export function AnalyticsReport({
  report,
  showPartners,
}: {
  report: Report;
  showPartners: boolean;
}) {
  const t = useTranslations("analytics");
  const locale = useLocale();
  const { totals } = report;
  // Users come from the app or site identifying them; without that, hide the empty numbers.
  const tracksUsers = totals.users > 0 || totals.signups > 0;
  return (
    <>
      <p className="mb-4 text-sm text-muted-foreground">
        {t("period", {
          from: formatDate(report.from, locale, "UTC"),
          to: formatDate(report.to, locale, "UTC"),
        })}
      </p>
      <ReportCurrencyNote
        report={report.reportCurrency}
        audience={showPartners ? "admin" : "partner"}
        className="-mt-3 mb-4"
      />
      <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-6">
        <Stat
          className={tracksUsers ? "md:col-span-2" : "md:col-span-3"}
          label={t("clicks")}
          value={totals.clicks}
          hint={t("visits", { count: totals.visits })}
        />
        {tracksUsers ? (
          <Stat
            className="md:col-span-2"
            label={t("users")}
            value={totals.users}
            hint={t("usersHint", { count: totals.signups })}
          />
        ) : null}
        <Stat
          className={tracksUsers ? "md:col-span-2" : "md:col-span-3"}
          label={t("customers")}
          value={totals.customers}
          hint={
            totals.customers > totals.linkCustomers
              ? t("conversionHintOther", {
                  rate: formatConversion(totals.linkCustomers, totals.visits),
                  count: totals.customers - totals.linkCustomers,
                })
              : t("conversionHint", {
                  rate: formatConversion(totals.linkCustomers, totals.visits),
                })
          }
        />
        <Stat
          className="md:col-span-3"
          label={t("revenue")}
          value={<MoneyTotal total={totals.total.revenue} />}
        />
        <Stat
          highlight
          className="sm:col-span-2 md:col-span-3"
          label={t("commission")}
          value={<MoneyTotal total={totals.total.commission} />}
          hint={t("conversions", { count: totals.conversions })}
        />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Card title={t("dailyClicks")} className="flex flex-col">
          <ClicksChart
            data={report.daily}
            label={t("dailyClicks")}
            visitsLabel={t("chartVisits")}
            otherLabel={t("chartBots")}
          />
        </Card>
        <Card title={t("referrers")}>
          {report.referrers.length === 0 ? (
            <Empty>{t("noData")}</Empty>
          ) : (
            <ul className="grid gap-2 text-sm">
              {report.referrers.map((row) => (
                <li key={row.referrerHost ?? "direct"} className="flex justify-between gap-3">
                  <span className="truncate">
                    {row.referrerHost === OTHER_CLICK_SOURCES
                      ? t("otherSources")
                      : (row.referrerHost ?? t("direct"))}
                  </span>
                  <span className="tabular-nums text-muted-foreground">{row.visits}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {report.channels.length === 0 && !showPartners ? (
        // Partners learn the channel tag exists; owners see the card once someone uses it.
        <Card title={t("channels")} className="mt-4">
          <p className="text-sm text-muted-foreground">{t("channelsEmpty")}</p>
        </Card>
      ) : null}
      {report.channels.length > 0 ? (
        <Card title={t("channels")} className="mt-4">
          <ul className="grid gap-2 text-sm">
            {report.channels.map((row) => (
              <li key={row.channel} className="flex justify-between gap-3">
                {row.channel === OTHER_CLICK_SOURCES ? (
                  <span className="truncate text-xs">{t("otherSources")}</span>
                ) : (
                  <span className="truncate font-mono text-xs">{row.channel}</span>
                )}
                <span className="tabular-nums text-muted-foreground">{row.clicks}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Breakdown
        byProgram={report.byProgram}
        byPartner={showPartners ? report.byPartner : null}
        showUsers={tracksUsers}
      />
    </>
  );
}
