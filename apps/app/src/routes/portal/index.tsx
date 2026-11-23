import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import {
  Card,
  ChartTabs,
  ClicksChart,
  CopyField,
  DailyBars,
  Empty,
  Money,
  PageHeader,
  Stat,
  StatusBadge,
} from "~/components/kit";
import { SetupChecklist } from "~/components/checklist";
import { NoMembership } from "~/components/no-membership";
import { PayeeCard, ProgramSwitcher } from "~/components/portal";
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
  formatMoney,
  maskCustomerId,
  percentChange,
  useDisplayTimeZone,
} from "~/lib/format";
import { getPortal } from "~/server/fns/portal";

export const Route = createFileRoute("/portal/")({
  validateSearch: z.object({ program: z.string().max(64).optional() }),
  loaderDeps: ({ search }) => ({ program: search.program }),
  loader: ({ deps }) => getPortal({ data: deps }).catch(() => null),
  component: PortalOverview,
});

type Metric = "clicks" | "earnings" | "sales";

const noSubscription = () => () => {};
const browserHour = () => new Date().getHours();
const greetingFor = (hour: number) => (hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening");

function PortalOverview() {
  const t = useTranslations("portal");
  const tp = useTranslations("programs");
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const data = Route.useLoaderData();
  const [metric, setMetric] = useState<Metric>("clicks");
  const hour = useSyncExternalStore(noSubscription, browserHour, () => null);

  if (!data) return <NoMembership />;
  if (!data.overview) {
    return (
      <>
        <PageHeader
          title={t("title")}
          description={data.program.name}
          actions={<ProgramSwitcher data={data} to="/portal" />}
        />
        <SetupChecklist steps={data.checklist} scope="portal" />
        <Card>
          <Empty>{data.partner.status === "rejected" ? t("rejected") : t("pendingReview")}</Empty>
          {data.partner.status === "rejected" && data.partner.statusReason ? (
            <p className="text-center text-sm text-muted-foreground">
              {t("rejectionNote", { reason: data.partner.statusReason })}
            </p>
          ) : null}
        </Card>
        <PayeeCard data={data} />
      </>
    );
  }
  const { overview, program } = data;
  const primaryCurrency = overview.balances[0]?.currency ?? "usd";
  const pending = overview.balances[0]?.pending ?? 0;
  const payable = overview.balances[0]?.approved ?? 0;
  const paid = overview.balances[0]?.paid ?? 0;
  const minimum = overview.payoutMinimums[primaryCurrency] ?? 0;
  const progress = minimum > 0 ? Math.min(100, Math.round((payable / minimum) * 100)) : null;
  const conversion =
    overview.clicks > 0 ? ((overview.referrals30 / overview.clicks) * 100).toFixed(2) : "0.00";
  const firstName = data.partner.name.split(" ")[0] ?? data.partner.name;
  const rate =
    "rateType" in program && program.rateType === "percent"
      ? `${(program.rateBps ?? 0) / 100}%`
      : "rateAmount" in program
        ? formatMoney(program.rateAmount ?? 0, program.rateCurrency ?? "usd", locale)
        : "";

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[clamp(32px,3.4vw,44px)] leading-[1.05] tracking-[-0.01em] text-primary">
            {t(`greeting.${hour === null ? overview.greeting : greetingFor(hour)}`, {
              name: firstName,
            })}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("period", {
              from: formatDate(overview.periodFrom, locale, timeZone),
              to: formatDate(overview.periodTo, locale, timeZone),
            })}
          </p>
        </div>
        <ProgramSwitcher data={data} to="/portal" />
      </div>
      {data.partner.status === "suspended" ? (
        <div className="mb-4">
          <StatusBadge state="suspended" />
        </div>
      ) : null}
      {!data.programOpen ? (
        <p className="mb-4 rounded-md border border-destructive/40 bg-card p-3 text-sm">
          {t("programEnded")}
        </p>
      ) : null}
      <SetupChecklist steps={data.checklist} scope="portal" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label={t("clicks")}
          value={overview.clicks}
          trend={{
            change: percentChange(overview.clicks, overview.previousClicks),
            label: t("vsPrevious"),
          }}
        />
        <Stat
          label={t("customers")}
          value={overview.referrals30}
          hint={t("conversion", { rate: `${conversion}%` })}
        />
        <Stat
          highlight
          label={t("earned30")}
          value={<Money amount={overview.earned30} currency={primaryCurrency} />}
          trend={{
            change: percentChange(overview.earned30, overview.earnedPrevious),
            label: t("vsPrevious"),
          }}
        />
        <Stat
          label={t("payable")}
          value={<Money amount={payable} currency={primaryCurrency} />}
          hint={t("paidToDate", {
            amount: formatMoney(paid, primaryCurrency, locale),
          })}
        />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Card
          title={t("performance")}
          actions={
            <ChartTabs
              value={metric}
              onChange={setMetric}
              options={[
                { key: "clicks", label: t("tabClicks") },
                { key: "earnings", label: t("tabEarnings") },
                { key: "sales", label: t("tabSales") },
              ]}
            />
          }
        >
          {metric === "clicks" ? (
            <ClicksChart data={overview.daily} />
          ) : metric === "earnings" ? (
            <DailyBars data={overview.earnings} />
          ) : (
            <DailyBars data={overview.sales} />
          )}
        </Card>
        <div className="rounded-xl border border-transparent bg-primary p-5 text-primary-foreground">
          <div className="flex items-center justify-between gap-2">
            <span className="font-display text-xl leading-tight">{t("balances")}</span>
            {progress !== null && progress >= 100 ? (
              <span className="rounded-full bg-primary-foreground px-2 py-0.5 text-[10px] font-bold tracking-wider text-primary uppercase">
                {t("ready")}
              </span>
            ) : null}
          </div>
          <div className="mt-2 font-display text-3xl">
            <Money amount={payable} currency={primaryCurrency} />
          </div>
          <div className="mt-1 text-xs text-primary-foreground/70">{t("payoutHint")}</div>
          {progress !== null ? (
            <div className="mt-4">
              <div className="flex justify-between text-xs text-primary-foreground/70">
                <span>
                  {t("minimum", {
                    amount: formatMoney(minimum, primaryCurrency, locale),
                  })}
                </span>
                <span>{progress}%</span>
              </div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-primary-foreground/20">
                <div
                  className="h-full rounded-full bg-primary-foreground"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          ) : null}
          <ul className="mt-4 grid gap-2 text-sm">
            <li className="flex justify-between gap-2">
              <span className="text-primary-foreground/70">
                {program.holdDays > 0
                  ? t("pendingHold", { days: program.holdDays })
                  : t("pendingNoHold")}
              </span>
              <Money amount={pending} currency={primaryCurrency} />
            </li>
            <li className="flex justify-between gap-2">
              <span className="text-primary-foreground/70">{t("payable")}</span>
              <Money amount={payable} currency={primaryCurrency} />
            </li>
            <li className="flex justify-between gap-2">
              <span className="text-primary-foreground/70">{t("paidShort")}</span>
              <Money amount={paid} currency={primaryCurrency} />
            </li>
          </ul>
          <Link
            to="/portal/payouts"
            className="mt-4 inline-block text-sm underline underline-offset-4"
          >
            {t("viewPayouts")}
          </Link>
        </div>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card
          title={t("linksTitle")}
          actions={
            <Link to="/portal/links" className="text-xs underline underline-offset-4">
              {t("manage")}
            </Link>
          }
        >
          <div className="grid gap-2">
            {data.links ? <CopyField value={data.links.via} /> : <Empty>{tc("none")}</Empty>}
            {overview.promotionCodes
              .filter((promo) => promo.active)
              .map((promo) => (
                <div key={promo.code}>
                  <div className="text-xs text-muted-foreground">{t("promotionCode")}</div>
                  <CopyField value={promo.code} />
                </div>
              ))}
          </div>
        </Card>
        <Card title={t("terms")}>
          {"holdDays" in program ? (
            <ul className="grid gap-1 text-sm">
              <li>
                {tp("rate")}: {rate}
              </li>
              <li>
                {tp("duration")}:{" "}
                {program.durationKind === "first_payment"
                  ? tp("firstPayment")
                  : program.durationKind === "lifetime"
                    ? tp("lifetime")
                    : `${program.durationMonths} ${tp("months")}`}
              </li>
              <li className="text-muted-foreground">
                {program.holdDays > 0
                  ? t("holdNote", { days: program.holdDays })
                  : t("holdNoteNone")}
              </li>
            </ul>
          ) : null}
        </Card>
      </div>
      <Card title={t("referredCustomers")} className="mt-4">
        {data.recentReferrals.length === 0 ? (
          <Empty>{t("noReferrals")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("customer")}</TableHead>
                <TableHead>{t("referredAt")}</TableHead>
                <TableHead>{tc("status")}</TableHead>
                <TableHead className="text-right">{t("earned")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.recentReferrals.map((row) => (
                <TableRow key={row.id + (row.currency ?? "")}>
                  <TableCell className="font-mono text-xs">
                    {maskCustomerId(row.stripeCustomerId)}
                  </TableCell>
                  <TableCell>{formatDate(row.createdAt, locale, timeZone)}</TableCell>
                  <TableCell>
                    {row.state ? <StatusBadge state={row.state} /> : tc("none")}
                  </TableCell>
                  <TableCell className="text-right">
                    {row.currency ? (
                      <Money amount={row.earned} currency={row.currency} />
                    ) : (
                      tc("none")
                    )}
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
