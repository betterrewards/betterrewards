import { useLocale, useTranslations } from "use-intl";
import {
  Card,
  ClicksChart,
  Empty,
  MoneyTotal,
  nativeSelectClass,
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
  reportCurrency: { currency: string; chosen: boolean; rateDate: string | null };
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
    <div className="flex flex-wrap items-center gap-2">
      <div
        role="group"
        aria-label={t("range")}
        className="inline-flex gap-1 rounded-full bg-muted p-1"
      >
        {RANGES.map((days) => (
          <button
            key={days}
            type="button"
            aria-pressed={props.days === days}
            onClick={() => props.onChange({ days, program: props.program })}
            className="cursor-pointer rounded-full px-3 py-1 text-xs font-medium aria-pressed:bg-card aria-pressed:shadow-sm"
          >
            {t("days", { days })}
          </button>
        ))}
      </div>
      {props.programs.length > 1 ? (
        <select
          aria-label={t("program")}
          className={nativeSelectClass}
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
    </div>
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

function Breakdown(props: {
  title: string;
  rows: (Counters & { id: string; name: string; programName?: string })[];
}) {
  const t = useTranslations("analytics");
  const locale = useLocale();
  return (
    <Card title={props.title} className="mt-4">
      {props.rows.length === 0 ? (
        <Empty>{t("noData")}</Empty>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("name")}</TableHead>
              <TableHead className="text-right">{t("clicks")}</TableHead>
              <TableHead className="text-right">{t("users")}</TableHead>
              <TableHead className="text-right">{t("signups")}</TableHead>
              <TableHead className="text-right">{t("customers")}</TableHead>
              <TableHead className="text-right">{t("conversionRate")}</TableHead>
              <TableHead className="text-right">{t("revenue")}</TableHead>
              <TableHead className="text-right">{t("commission")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {props.rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <div className="font-medium">{row.name}</div>
                  {row.programName ? (
                    <div className="text-xs text-muted-foreground">{row.programName}</div>
                  ) : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">{row.clicks}</TableCell>
                <TableCell className="text-right tabular-nums">{row.users}</TableCell>
                <TableCell className="text-right tabular-nums">{row.signups}</TableCell>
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
          className="md:col-span-2"
          label={t("clicks")}
          value={totals.clicks}
          hint={t("visits", { count: totals.visits })}
        />
        <Stat
          className="md:col-span-2"
          label={t("users")}
          value={totals.users}
          hint={t("usersHint", { count: totals.signups })}
        />
        <Stat
          className="md:col-span-2"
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
        <Card title={t("dailyClicks")}>
          <ClicksChart data={report.daily} />
        </Card>
        <Card title={t("referrers")}>
          {report.referrers.length === 0 ? (
            <Empty>{t("noData")}</Empty>
          ) : (
            <ul className="grid gap-2 text-sm">
              {report.referrers.map((row) => (
                <li key={row.referrerHost ?? "direct"} className="flex justify-between gap-3">
                  <span className="truncate">{row.referrerHost ?? t("direct")}</span>
                  <span className="tabular-nums text-muted-foreground">{row.visits}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {report.channels.length > 0 ? (
        <Card title={t("channels")} className="mt-4">
          <ul className="grid gap-2 text-sm">
            {report.channels.map((row) => (
              <li key={row.channel} className="flex justify-between gap-3">
                <span className="truncate font-mono text-xs">{row.channel}</span>
                <span className="tabular-nums text-muted-foreground">{row.clicks}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Breakdown title={t("byProgram")} rows={report.byProgram} />
      {showPartners ? <Breakdown title={t("byPartner")} rows={report.byPartner} /> : null}
    </>
  );
}
