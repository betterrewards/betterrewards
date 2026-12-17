import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, Check, Circle, Clock, Copy, Plus } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { SetupChecklist } from "~/components/checklist";
import { en } from "~/i18n/messages";
import {
  AreaTrend,
  Card,
  ChartTabs,
  CopyField,
  Empty,
  Money,
  MoneyTotal,
  PageHeader,
  ReportCurrencyNote,
  Stat,
  StatusBadge,
} from "~/components/kit";
import { NoMembership } from "~/components/no-membership";
import { ProgramSwitcher } from "~/components/portal";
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
  formatConversion,
  formatDate,
  formatMoney,
  percentChange,
  useDisplayTimeZone,
} from "~/lib/format";
import { cn } from "~/lib/utils";
import { getPortal } from "~/server/fns/portal";

export const Route = createFileRoute("/portal/")({
  validateSearch: z.object({ program: z.string().max(64).optional() }),
  loaderDeps: ({ search }) => ({ program: search.program }),
  loader: ({ deps }) => getPortal({ data: deps }).catch(() => null),
  component: PortalOverview,
});

type Metric = "earnings" | "clicks" | "sales";
type PortalData = NonNullable<Awaited<ReturnType<typeof getPortal>>>;
type Entry = PortalData["entries"][number];

const noSubscription = () => () => {};
const isGreetingKey = (key: string): key is keyof typeof en.portal.greeting =>
  Object.hasOwn(en.portal.greeting, key);
const browserHour = () => new Date().getHours();
const greetingFor = (hour: number) =>
  hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 18 ? "afternoon" : "evening";

const COMMISSION_FILTERS = [
  { key: "all", label: "filterAll" },
  { key: "pending", label: "filterPending" },
  { key: "approved", label: "filterPayable" },
  { key: "paid", label: "filterPaid" },
  { key: "void", label: "filterVoid" },
] as const;
const PAGE_SIZE = 6;

function CopyLinkButton({ value }: { value: string }) {
  const t = useTranslations("portal");
  const [copied, setCopied] = useState(false);
  return (
    <Button
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check /> : <Copy />}
      {copied ? t("linkCopied") : t("copyLink")}
    </Button>
  );
}

function RecentCommissions(props: {
  entries: Entry[];
  programName: string;
  rate: string;
  code: string | null;
  promoCode: string | null;
}) {
  const t = useTranslations("portal");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const [filter, setFilter] = useState<(typeof COMMISSION_FILTERS)[number]["key"]>("all");
  const [page, setPage] = useState(0);
  const rows =
    filter === "all" ? props.entries : props.entries.filter((entry) => entry.state === filter);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const visible = rows.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  const via = (entry: (typeof rows)[number]) =>
    entry.source === "promotion_code"
      ? (props.promoCode ?? t("viaCode"))
      : props.code
        ? `?via=${props.code}`
        : "—";
  const status = (entry: (typeof rows)[number]) => (
    <span className="flex flex-wrap items-center gap-2">
      <StatusBadge state={entry.state} />
      {entry.state === "pending" ? (
        <span className="text-xs text-muted-foreground">
          {t("clearsOn", { date: formatDate(entry.availableAt, locale, "UTC") })}
        </span>
      ) : null}
    </span>
  );
  return (
    <Card className="mt-4">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-[22px] leading-tight">{t("recentCommissions")}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("recentSubtitle")}</p>
        </div>
        <ChartTabs
          value={filter}
          onChange={(value) => {
            setFilter(value);
            setPage(0);
          }}
          options={COMMISSION_FILTERS.map((option) => ({
            key: option.key,
            label: t(option.label),
          }))}
        />
      </div>
      {visible.length === 0 ? (
        <Empty>{t("noCommissionsYet")}</Empty>
      ) : (
        <>
          {/* A table from md up; below it, one card per commission with the amount in view. */}
          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columnDate")}</TableHead>
                  <TableHead>{t("columnProgram")}</TableHead>
                  <TableHead>{t("columnVia")}</TableHead>
                  <TableHead className="text-right">{t("columnSale")}</TableHead>
                  <TableHead className="text-right">{t("columnRate")}</TableHead>
                  <TableHead className="text-right">{t("columnCommission")}</TableHead>
                  <TableHead>{t("columnStatus")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell>{formatDate(entry.createdAt, locale, timeZone)}</TableCell>
                    <TableCell>
                      <div>{props.programName}</div>
                      {entry.products.length > 0 ? (
                        <div className="max-w-44 truncate text-xs text-muted-foreground">
                          {entry.products.join(", ")}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{via(entry)}</TableCell>
                    <TableCell className="text-right">
                      {entry.revenue != null && entry.kind === "earning" ? (
                        <Money amount={entry.revenue} currency={entry.currency} />
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{props.rate}</TableCell>
                    <TableCell className="text-right font-semibold">
                      <Money amount={entry.amount} currency={entry.currency} />
                    </TableCell>
                    <TableCell>{status(entry)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="m-0 grid list-none p-0 md:hidden">
            {visible.map((entry) => (
              <li
                key={entry.id}
                className="grid gap-1.5 border-b py-3 first:pt-0 last:border-0 last:pb-0"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium">{props.programName}</div>
                    <div className="text-xs text-muted-foreground">
                      {formatDate(entry.createdAt, locale, timeZone)}
                    </div>
                  </div>
                  <Money
                    amount={entry.amount}
                    currency={entry.currency}
                    className="flex-none font-semibold"
                  />
                </div>
                <div className="text-xs text-muted-foreground">
                  {[
                    entry.products.join(", "),
                    entry.revenue != null && entry.kind === "earning"
                      ? t("mobileSale", {
                          sale: formatMoney(entry.revenue, entry.currency, locale),
                          rate: props.rate,
                        })
                      : null,
                    via(entry),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
                {status(entry)}
              </li>
            ))}
          </ul>
          {pages > 1 ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{t("showingCount", { shown: visible.length, total: rows.length })}</span>
              <span className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={current === 0}
                  onClick={() => setPage(current - 1)}
                >
                  {t("previousPage")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={current >= pages - 1}
                  onClick={() => setPage(current + 1)}
                >
                  {t("nextPage")}
                </Button>
              </span>
            </div>
          ) : null}
        </>
      )}
    </Card>
  );
}

function PortalOverview() {
  const t = useTranslations("portal");
  const tp = useTranslations("programs");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const data = Route.useLoaderData();
  const [metric, setMetric] = useState<Metric>("earnings");
  const hour = useSyncExternalStore(noSubscription, browserHour, () => null);

  if (!data) return <NoMembership />;
  if (!data.overview) {
    const pendingRate =
      data.program.rateType === "percent"
        ? `${(data.program.rateBps ?? 0) / 100}%`
        : formatMoney(data.program.rateAmount ?? 0, data.program.rateCurrency ?? "usd", locale);
    const pendingDuration =
      data.program.durationKind === "first_payment"
        ? tp("firstPayment")
        : data.program.durationKind === "lifetime"
          ? tp("lifetime")
          : tp("monthsCount", { months: Number(data.program.durationMonths) });
    return (
      <>
        <PageHeader
          title={t("title")}
          description={data.program.name}
          actions={<ProgramSwitcher data={data} to="/portal" />}
        />
        {data.partner.status === "pending" ? (
          <div className="grid gap-4">
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <span className="flex size-10 flex-none items-center justify-center rounded-xl bg-secondary text-primary">
                    <Clock className="size-5" aria-hidden />
                  </span>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-display text-xl leading-tight">{t("pendingReview")}</h2>
                      <StatusBadge state="pending" />
                    </div>
                    <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
                      {t("pendingSince", {
                        date: formatDate(data.partner.createdAt, locale, timeZone),
                        program: data.program.name,
                      })}{" "}
                      {t("pendingSla")}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button asChild size="sm" variant="outline">
                    <Link to="/portal/account">{t("pendingProfileCta")}</Link>
                  </Button>
                  {data.payee ? null : (
                    <Button asChild size="sm">
                      <Link to="/portal/account" search={{ tab: "payout" }}>
                        {t("payoutMethodCta")}
                      </Link>
                    </Button>
                  )}
                </div>
              </div>
            </Card>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card title={t("pendingSummaryTitle")}>
                <dl className="m-0 grid gap-3 text-sm">
                  <div className="flex items-baseline justify-between gap-4 border-b pb-2.5">
                    <dt className="text-muted-foreground">{t("pendingTermsCommission")}</dt>
                    <dd className="m-0 text-right font-semibold">
                      {pendingRate} · {pendingDuration}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4 border-b pb-2.5">
                    <dt className="text-muted-foreground">{t("pendingTermsWindow")}</dt>
                    <dd className="m-0 text-right font-medium">
                      {t("pendingTermsDays", { days: data.program.attributionWindowDays })}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4 border-b pb-2.5">
                    <dt className="text-muted-foreground">{t("pendingTermsHold")}</dt>
                    <dd className="m-0 text-right font-medium">
                      {data.program.holdDays > 0
                        ? t("pendingTermsDays", { days: data.program.holdDays })
                        : t("pendingTermsHoldNone")}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4">
                    <dt className="text-muted-foreground">{t("pendingReservedCode")}</dt>
                    <dd className="m-0 text-right font-medium">
                      {data.partner.requestedCode ? (
                        <code className="rounded border bg-muted px-2 py-0.5 font-mono text-xs">
                          {data.partner.requestedCode}
                        </code>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          {t("pendingReservedCodeNone")}
                        </span>
                      )}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4 border-t pt-2.5">
                    <dt className="text-muted-foreground">{t("pendingLinkPreview")}</dt>
                    <dd className="m-0 max-w-[60%] text-right">
                      <code
                        aria-disabled="true"
                        className="block truncate rounded border bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground"
                      >
                        {(() => {
                          try {
                            const url = new URL(data.program.destinationUrl);
                            url.searchParams.set(
                              "via",
                              (data.partner.requestedCode ?? "yourcode").toLowerCase(),
                            );
                            return url.toString();
                          } catch {
                            return data.program.destinationUrl;
                          }
                        })()}
                      </code>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {t("pendingLinkHint")}
                      </span>
                    </dd>
                  </div>
                </dl>
              </Card>

              <Card title={t("pendingNextStepsTitle")}>
                <ul className="m-0 grid list-none gap-3 p-0 text-sm">
                  <li className="flex items-start gap-2.5">
                    <Clock className="mt-0.5 size-4 flex-none text-primary" aria-hidden />
                    <span>{t("pendingNextStepReview")}</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    {data.payee ? (
                      <Check className="mt-0.5 size-4 flex-none text-chart-3" aria-hidden />
                    ) : (
                      <Circle
                        className="mt-0.5 size-4 flex-none text-muted-foreground"
                        aria-hidden
                      />
                    )}
                    <div className="grid gap-1">
                      <span>
                        {data.payee
                          ? t("pendingNextStepPayoutReady", {
                              method: t(`methods.${data.payee.method}`),
                            })
                          : t("pendingNextStepPayoutTodo")}
                      </span>
                      {!data.payee ? (
                        <Link
                          to="/portal/account"
                          search={{ tab: "payout" }}
                          className="w-fit text-xs font-semibold text-primary underline underline-offset-4"
                        >
                          {t("payoutMethodCta")}
                        </Link>
                      ) : null}
                    </div>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <Check className="mt-0.5 size-4 flex-none text-chart-3" aria-hidden />
                    <div className="grid gap-1">
                      <span>{t("pendingNextStepProfile")}</span>
                      <Link
                        to="/portal/account"
                        className="w-fit text-xs font-semibold text-primary underline underline-offset-4"
                      >
                        {t("pendingProfileCta")}
                      </Link>
                    </div>
                  </li>
                </ul>
              </Card>
            </div>
          </div>
        ) : (
          <Card>
            <Empty>{data.partner.status === "rejected" ? t("rejected") : t("pendingReview")}</Empty>
            {data.partner.status === "rejected" && data.partner.statusReason ? (
              <p className="text-center text-sm text-muted-foreground">
                {t("rejectionNote", { reason: data.partner.statusReason })}
              </p>
            ) : null}
            {data.partner.status === "rejected" ? (
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {data.programOpen && "slug" in data.program ? (
                  <Button asChild size="sm">
                    <Link to="/join/$slug" params={{ slug: data.program.slug }}>
                      {t("reapply")}
                    </Link>
                  </Button>
                ) : null}
                <Button asChild size="sm" variant="outline">
                  <Link to="/portal/programs">{t("browsePrograms")}</Link>
                </Button>
              </div>
            ) : null}
          </Card>
        )}
      </>
    );
  }
  const { overview, program } = data;
  if (!("holdDays" in program)) return null;
  const primaryCurrency = overview.balances[0]?.currency ?? "usd";
  const pending = overview.balances[0]?.pending ?? 0;
  const approvedTotal = overview.balances[0]?.approved ?? 0;
  const processing = overview.payouts
    .filter(
      (payout) =>
        (payout.status === "pending" || payout.status === "submitted") &&
        payout.currency === primaryCurrency,
    )
    .reduce((sum, payout) => sum + payout.amount, 0);
  const payable = Math.max(0, approvedTotal - processing);
  const paid = overview.balances[0]?.paid ?? 0;
  const minimum = overview.payoutMinimums[primaryCurrency] ?? 0;
  const payableProgress = minimum > 0 ? Math.min(100, Math.round((payable / minimum) * 100)) : null;
  const projectedProgress =
    minimum > 0 ? Math.min(100, Math.round(((payable + pending) / minimum) * 100)) : null;
  const isProcessingOnly = processing > 0 && payable === 0;
  const ready = payable > 0 && payable >= minimum;
  // Money still in hold: when it is actually paid (the next payout date alone misleads when
  // the hold ends after it).
  const upcoming =
    data.upcoming && data.upcoming.currency === primaryCurrency ? data.upcoming : null;
  const upcomingFirst = payable === 0 && !isProcessingOnly ? upcoming : null;
  const upcomingLater =
    (payable > 0 || isProcessingOnly) && upcoming && !upcoming.belowMinimum ? upcoming : null;
  // Same rate as Analytics: customers who came through a link, out of visits (bots excluded).
  const conversion = formatConversion(overview.linkReferrals30, overview.visits);
  const otherCustomers = overview.referrals30 - overview.linkReferrals30;
  // A comparison against the previous 30 days is meaningless in the first month.
  const isNewPartner =
    new Date(overview.periodTo).getTime() - new Date(data.partner.createdAt).getTime() <
    30 * 24 * 3600 * 1000;
  const firstName = data.partner.name.split(" ")[0] ?? data.partner.name;
  const rate =
    program.rateType === "percent"
      ? `${(program.rateBps ?? 0) / 100}%`
      : formatMoney(program.rateAmount ?? 0, program.rateCurrency ?? "usd", locale);
  const duration =
    program.durationKind === "first_payment"
      ? tp("firstPayment")
      : program.durationKind === "lifetime"
        ? tp("lifetime")
        : tp("monthsCount", { months: Number(program.durationMonths) });
  const series =
    metric === "earnings"
      ? overview.earnings
      : metric === "clicks"
        ? overview.daily.map((day) => ({ day: day.day, value: day.clicks }))
        : overview.sales;
  const total = series.reduce((sum, point) => sum + point.value, 0);
  const peak = series.reduce(
    (best, point) => (point.value > best.value ? point : best),
    series[0] ?? { day: "", value: 0 },
  );
  const show = (value: number) =>
    metric === "earnings"
      ? formatMoney(value, overview.reportCurrency.currency, locale)
      : String(value);
  const activePromo = overview.promotionCodes.find((promo) => promo.active)?.code ?? null;

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[clamp(32px,3.4vw,44px)] leading-[1.05] tracking-[-0.01em] text-primary">
            {t(
              `greeting.${hour === null ? (isGreetingKey(overview.greeting) ? overview.greeting : "evening") : greetingFor(hour)}`,
              {
                name: firstName,
              },
            )}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("period", {
              from: formatDate(overview.periodFrom, locale, "UTC"),
              to: formatDate(overview.periodTo, locale, "UTC"),
            })}
          </p>
          <ReportCurrencyNote
            report={overview.reportCurrency}
            audience="partner"
            className="mt-1"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <ProgramSwitcher data={data} to="/portal" />
          {data.links ? <CopyLinkButton value={data.links.via} /> : null}
        </div>
      </div>
      {data.partner.status === "suspended" ? (
        <div className="mb-4">
          <StatusBadge state="suspended" />
        </div>
      ) : null}
      {!data.programOpen ? (
        <p className="mb-4 rounded-2xl border border-destructive/40 bg-card p-3 text-sm">
          {t("programEnded")}
        </p>
      ) : null}
      {!data.billingReady ? (
        <p className="mb-4 rounded-2xl border border-chart-2/50 bg-chart-2/10 p-3 text-sm">
          {t("preLaunchNotice")}
        </p>
      ) : null}
      <SetupChecklist steps={data.checklist} scope="portal" />
      {data.canLinkNetwork ? (
        <a
          href="/api/network/link-account"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-secondary px-4 py-3 hover:opacity-85"
        >
          <span className="min-w-0">
            <span className="block text-sm font-semibold">{t("linkNetworkTitle")}</span>
            <span className="block text-xs text-muted-foreground">{t("linkNetworkBody")}</span>
          </span>
          <span className="inline-flex items-center gap-1 text-sm font-medium">
            {t("linkNetworkCta")}
            <ArrowUpRight className="size-4" aria-hidden />
          </span>
        </a>
      ) : data.networkProgramsUrl ? (
        <a
          href={data.networkProgramsUrl}
          className="mb-4 flex items-center justify-between gap-2 rounded-2xl bg-secondary px-4 py-3 text-sm font-medium hover:opacity-85"
        >
          {t("networkPrograms")}
          <ArrowUpRight className="size-4 flex-none" aria-hidden />
        </a>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label={t("clicks")}
          value={overview.clicks}
          trend={
            isNewPartner
              ? undefined
              : {
                  change: percentChange(overview.clicks, overview.previousClicks),
                  label: t("vsPrevious"),
                }
          }
          hint={isNewPartner ? t("newPartnerHint") : undefined}
        />
        <Stat
          label={t("customers")}
          value={overview.referrals30}
          hint={
            otherCustomers > 0
              ? t("conversionOther", { rate: conversion, count: otherCustomers })
              : t("conversion", { rate: conversion })
          }
        />
        <Stat
          highlight
          label={t("earned30")}
          value={<MoneyTotal total={overview.earned30} />}
          trend={
            isNewPartner
              ? undefined
              : {
                  change: percentChange(overview.earned30.amount, overview.earnedPrevious.amount),
                  label: t("vsPrevious"),
                }
          }
          hint={isNewPartner ? t("newPartnerHint") : undefined}
        />
        <Stat
          label={t("payable")}
          value={<Money amount={payable} currency={primaryCurrency} />}
          hint={
            processing > 0
              ? t("processingHint", { amount: formatMoney(processing, primaryCurrency, locale) })
              : upcomingFirst
                ? t("holdClearsOn", { date: formatDate(upcomingFirst.payableOn, locale, "UTC") })
                : data.nextPayoutOn
                  ? t("sendsOn", { date: formatDate(data.nextPayoutOn, locale, "UTC") })
                  : t("paidToDate", { amount: formatMoney(paid, primaryCurrency, locale) })
          }
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.7fr_1fr]">
        <Card>
          <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-[22px] leading-tight">{t("performance")}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {metric === "earnings"
                  ? t("earnedSubtitle")
                  : metric === "clicks"
                    ? t("clicksSubtitle")
                    : t("salesSubtitle")}
              </p>
            </div>
            <ChartTabs
              value={metric}
              onChange={setMetric}
              options={[
                { key: "earnings", label: t("tabEarnings") },
                { key: "clicks", label: t("tabClicks") },
                { key: "sales", label: t("tabSales") },
              ]}
            />
          </div>
          <p className="mb-3 flex flex-wrap items-baseline gap-2">
            <span className="font-display text-[28px] leading-none tabular-nums">
              {show(total)}
            </span>
            <span className="text-xs text-muted-foreground">
              {peak.value > 0
                ? t("peak", {
                    amount: show(peak.value),
                    day: formatDate(peak.day, locale, "UTC"),
                  })
                : t("totalOnly")}
            </span>
          </p>
          <AreaTrend data={series} />
        </Card>

        <section className="halftone relative flex min-w-0 flex-col gap-4 overflow-hidden rounded-[20px] bg-primary p-[22px] text-primary-foreground">
          <span
            aria-hidden="true"
            className="halftone absolute -right-12 -bottom-12 size-40 rounded-full bg-chart-2"
          />
          <div className="relative flex items-center justify-between gap-2">
            <h2 className="font-display text-[24px] leading-none">{t("nextPayout")}</h2>
            {isProcessingOnly ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-chart-2 px-2.5 py-1 text-[10px] font-bold tracking-wider text-[#17183b] uppercase">
                {t("processingBadge")}
              </span>
            ) : ready ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-primary-foreground px-2.5 py-1 text-[10px] font-bold tracking-wider text-primary uppercase">
                <Check className="size-3" aria-hidden />
                {t("ready")}
              </span>
            ) : null}
          </div>
          <div className="relative">
            <div className="font-display text-[42px] leading-none tabular-nums">
              <Money
                amount={
                  isProcessingOnly ? processing : upcomingFirst ? upcomingFirst.amount : payable
                }
                currency={primaryCurrency}
              />
            </div>
            <div className="mt-1.5 text-xs text-primary-foreground/80">
              {isProcessingOnly
                ? t("processingNote")
                : upcomingFirst
                  ? [
                      upcomingFirst.belowMinimum
                        ? t("belowMinimumNote", {
                            amount: formatMoney(upcomingFirst.minimum, primaryCurrency, locale),
                          })
                        : upcomingFirst.paidOn
                          ? t("expectedOn", {
                              date: formatDate(upcomingFirst.paidOn, locale, "UTC"),
                            })
                          : t("expectedManual"),
                      t("payableFrom", {
                        date: formatDate(upcomingFirst.payableOn, locale, "UTC"),
                      }),
                    ].join(" · ")
                  : data.nextPayoutOn
                    ? t("sendsOn", { date: formatDate(data.nextPayoutOn, locale, "UTC") })
                    : t("sendsManual")}
            </div>
            {upcomingLater ? (
              <div className="mt-1 text-xs text-primary-foreground/80">
                {upcomingLater.paidOn &&
                data.nextPayoutOn &&
                new Date(upcomingLater.paidOn).toISOString().slice(0, 10) ===
                  new Date(data.nextPayoutOn).toISOString().slice(0, 10)
                  ? t("samePayoutUpcoming", {
                      amount: formatMoney(upcomingLater.amount, primaryCurrency, locale),
                      payable: formatDate(upcomingLater.payableOn, locale, "UTC"),
                    })
                  : t("thenUpcoming", {
                      amount: formatMoney(upcomingLater.amount, primaryCurrency, locale),
                      date: formatDate(
                        upcomingLater.paidOn ?? upcomingLater.payableOn,
                        locale,
                        "UTC",
                      ),
                    })}
              </div>
            ) : null}
          </div>
          {!isProcessingOnly && payableProgress !== null && projectedProgress !== null ? (
            <div className="relative">
              <div className="flex justify-between text-xs text-primary-foreground/80">
                <span>
                  {t("minimum", { amount: formatMoney(minimum, primaryCurrency, locale) })}
                </span>
                <span>
                  {upcomingFirst
                    ? `${projectedProgress}% (${t("inHoldSuffix")})`
                    : payableProgress >= 100
                      ? t("minimumReachedShort")
                      : `${payableProgress}%`}
                </span>
              </div>
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={upcomingFirst ? projectedProgress : payableProgress}
                className="relative mt-1 h-1.5 overflow-hidden rounded-full bg-primary-foreground/25"
              >
                {projectedProgress > payableProgress ? (
                  <div
                    className="absolute inset-y-0 left-0 rounded-full bg-[#f7b07a]"
                    style={{ width: `${projectedProgress}%` }}
                  />
                ) : null}
                <div
                  className="relative h-full rounded-full bg-primary-foreground"
                  style={{ width: `${payableProgress}%` }}
                />
              </div>
            </div>
          ) : null}
          <ul className="relative m-0 grid list-none gap-0 rounded-2xl bg-card p-0 px-4 py-1 text-sm text-card-foreground">
            {(
              [
                [
                  program.holdDays > 0
                    ? t("pendingHold", { days: program.holdDays })
                    : t("pendingNoHold"),
                  pending,
                  "bg-[#f7b07a]",
                ],
                [t("payable"), payable, "bg-primary"],
                ...(processing > 0 ? ([[t("inPayout"), processing, "bg-chart-2"]] as const) : []),
                [t("paidShort"), paid, "bg-[#66ae3e]"],
              ] as const
            ).map(([label, amount, dot]) => (
              <li
                key={label}
                className="flex items-center justify-between gap-2 border-b border-border py-2.5 last:border-b-0"
              >
                <span className="flex items-center gap-2">
                  <span className={cn("size-2 rounded-full", dot)} aria-hidden />
                  {label}
                </span>
                <Money amount={amount} currency={primaryCurrency} className="font-semibold" />
              </li>
            ))}
          </ul>
          {!data.payee && (pending > 0 || payable > 0) ? (
            <div className="relative flex flex-wrap items-center justify-between gap-2 rounded-xl bg-primary-foreground/15 px-3.5 py-2.5 text-xs">
              <span>{t("payeeWarningText")}</span>
              <Link
                to="/portal/account"
                search={{ tab: "payout" }}
                className="inline-flex items-center gap-1 rounded-full bg-primary-foreground px-2.5 py-1 font-bold text-primary hover:opacity-90"
              >
                {t("payeeWarningCta")}
                <ArrowRight className="size-3" aria-hidden />
              </Link>
            </div>
          ) : null}
          <Link
            to="/portal/payouts"
            search={{ program: program.id }}
            className="relative inline-flex w-fit items-center gap-1.5 border-b border-primary-foreground pb-0.5 text-xs font-semibold"
          >
            {t("payoutHistory")}
            <ArrowRight className="size-3" aria-hidden />
          </Link>
        </section>
      </div>

      <Card className="mt-4">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-[22px] leading-tight">{t("linksTitle")}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{t("linksSubtitle")}</p>
          </div>
          {data.hasOtherOpenPrograms ? (
            <Button asChild variant="outline" size="sm">
              <Link to="/portal/programs">
                <Plus />
                {t("joinProgram")}
              </Link>
            </Button>
          ) : null}
        </div>
        <div className="grid items-center gap-4 rounded-2xl border bg-background p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto]">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-11 flex-none items-center justify-center rounded-xl bg-chart-2 font-display text-xl text-[#17183b]">
              {program.name.charAt(0).toUpperCase()}
            </span>
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-2">
                <span className="truncate font-display text-lg leading-tight">{program.name}</span>
                <span
                  className={cn(
                    "text-[10px] font-bold tracking-wider uppercase",
                    data.programOpen ? "text-chart-3" : "text-muted-foreground",
                  )}
                >
                  ● {data.programOpen ? t("liveProgram") : t("endedProgram")}
                </span>
              </span>
              <span className="block text-xs text-muted-foreground">
                {rate} · {duration}
              </span>
            </span>
          </div>
          <div className="grid min-w-0 gap-2">
            {data.links ? (
              <CopyField value={data.links.via} label={t("copyReferralLink")} />
            ) : (
              <Empty>{t("programEnded")}</Empty>
            )}
            {activePromo ? (
              <div>
                <div className="mb-1 text-xs text-muted-foreground">{t("promotionCode")}</div>
                <CopyField value={activePromo} label={t("copyPromoCode")} />
              </div>
            ) : null}
          </div>
          <dl className="m-0 grid grid-cols-3 gap-5 text-center">
            {(
              [
                [t("clicks30Short"), overview.clicks],
                [t("customers30Short"), overview.referrals30],
                [t("earned30Short"), <MoneyTotal key="earned" total={overview.earned30} />],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt className="font-mono text-[10px] tracking-[0.1em] text-muted-foreground uppercase">
                  {label}
                </dt>
                <dd className="m-0 mt-1 text-sm font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Card>

      <RecentCommissions
        entries={data.entries}
        programName={program.name}
        rate={rate}
        code={overview.codes[0] ?? null}
        promoCode={activePromo}
      />
    </>
  );
}
