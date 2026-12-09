import { createFileRoute, Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  Check,
  Circle,
  ExternalLink,
  Plus,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { SetupChecklist } from "~/components/checklist";
import {
  BarsWithLine,
  Card,
  Empty,
  MoneyTotal,
  PromptButton,
  ReportCurrencyNote,
  Stat,
  useAction,
} from "~/components/kit";
import { Button } from "~/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDate, formatMoney, percentChange, useDisplayTimeZone } from "~/lib/format";
import type { PartnerChannel, PartnerProofLink } from "~/lib/onboarding";
import { getOverview, setPartnerStatusFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/")({
  loader: () => getOverview(),
  component: Overview,
});

function initials(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

const AVATAR_TONES = ["bg-primary", "bg-[#6a2e7e]", "bg-[#3f8f3a]", "bg-chart-2", "bg-[#d9573a]"];

function Overview() {
  const t = useTranslations("overview");
  const tp = useTranslations("programs");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const data = Route.useLoaderData();
  const { run, pending } = useAction();

  // Totals are in the report currency; amounts it cannot convert follow them.
  const reportCurrency = data.reportCurrency.currency;
  const money = (amount: number) => formatMoney(amount, reportCurrency, locale);
  const revenue30 = data.revenue30.amount;
  const averageSale = data.sales30 > 0 ? Math.round(revenue30 / data.sales30) : 0;
  const commissionShare =
    revenue30 > 0 ? `${((data.commission30.amount / revenue30) * 100).toFixed(1)}%` : "0%";
  const [program, ...otherPrograms] = data.activePrograms;
  const waitingApplications = data.pendingPartners + data.pendingNetworkApplications;
  const connectedBilling = [
    data.stripeConnected && "Stripe",
    data.revenueCatConnected && "RevenueCat",
    data.appleConnected && "iOS",
    data.googlePlayConnected && "Android",
  ].filter((name): name is string => Boolean(name));
  const billingLinkTo =
    data.stripeConnected || connectedBilling.length === 0
      ? "/admin/stripe"
      : data.revenueCatConnected
        ? "/admin/revenuecat"
        : data.appleConnected
          ? "/admin/apple"
          : "/admin/google-play";

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[clamp(32px,3.4vw,44px)] leading-[1.05] tracking-[-0.01em] text-primary">
            {data.businessName ? t("title", { name: data.businessName }) : t("titleNoName")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t(data.readiness.billingDone ? "period" : "periodUnverified", {
              from: formatDate(data.periodFrom, locale, "UTC"),
              to: formatDate(data.periodTo, locale, "UTC"),
            })}
          </p>
          <ReportCurrencyNote report={data.reportCurrency} audience="admin" className="mt-1" />
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            to={billingLinkTo}
            className="inline-flex items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
          >
            <span
              className={`size-1.5 rounded-full ${connectedBilling.length > 0 ? "bg-chart-3" : "bg-chart-2"}`}
              aria-hidden
            />
            {connectedBilling.length > 0
              ? t("billingConnected", { providers: connectedBilling.join(" · ") })
              : t("billingMissing")}
          </Link>
          <Button asChild>
            <Link to="/admin/programs">
              <Plus />
              {t("newProgram")}
            </Link>
          </Button>
        </div>
      </div>
      {!data.readiness.launchReady ? (
        <NotReadyAlert readiness={data.readiness} />
      ) : (
        <SetupChecklist steps={data.checklist} scope="admin" />
      )}
      {data.jobsHealth && (data.jobsHealth.backlogged > 0 || data.jobsHealth.failed > 0) ? (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2.5 rounded-2xl border border-chart-2/50 bg-chart-2/10 px-4 py-3 text-sm"
        >
          <AlertTriangle className="mt-0.5 size-4 flex-none text-chart-2" aria-hidden />
          <p className="m-0">
            <strong className="font-semibold">{t("jobsAlertTitle")}</strong>{" "}
            {t("jobsAlertBody", {
              backlogged: data.jobsHealth.backlogged,
              failed: data.jobsHealth.failed,
            })}
          </p>
        </div>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          highlight
          label={t("revenueDriven")}
          icon={TrendingUp}
          value={<MoneyTotal total={data.revenue30} />}
          trend={{
            change: percentChange(revenue30, data.revenuePrevious.amount),
            label: t("vsPrevious"),
          }}
        />
        <Stat
          label={t("verifiedSales")}
          icon={BadgeCheck}
          value={data.sales30}
          hint={t("averageSale", { amount: money(averageSale) })}
        />
        <Stat
          label={t("activePartners")}
          icon={Users}
          value={data.activePartners}
          hint={t("joinedThisMonth", { count: data.joinedPartners })}
        />
        <Stat
          label={t("commissionAccrued")}
          icon={Wallet}
          value={<MoneyTotal total={data.commission30} />}
          hint={t("ofRevenue", { rate: commissionShare })}
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.7fr_1fr]">
        <Card className="flex flex-col">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-[22px] leading-tight">{t("revenueVsCommission")}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">{t("dailyFromStripe")}</p>
            </div>
            <span className="flex items-center gap-4 text-xs">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm bg-primary" aria-hidden />
                {t("revenueLegend")}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-[3px] w-3.5 rounded-full bg-chart-2" aria-hidden />
                {t("commissionLegend")}
              </span>
            </span>
          </div>
          <BarsWithLine
            bars={data.revenue}
            line={data.commission}
            label={t("revenueVsCommission")}
          />
        </Card>
        <Card
          title={t("applications")}
          className={waitingApplications > 0 ? "border-foreground" : undefined}
          actions={
            waitingApplications > 0 ? (
              <span className="rounded-full bg-chart-2 px-2.5 py-0.5 text-[10px] font-bold tracking-wider text-[#17183b] uppercase">
                {t("waiting", { count: waitingApplications })}
              </span>
            ) : null
          }
        >
          {data.pendingNetworkApplications > 0 ? (
            <Link
              to="/admin/network"
              className="mb-3 flex items-center justify-between gap-2 rounded-xl bg-secondary px-3 py-2.5 text-sm font-medium hover:opacity-85"
            >
              {t("networkWaiting", { count: data.pendingNetworkApplications })}
              <ArrowRight className="size-4 flex-none" aria-hidden />
            </Link>
          ) : null}
          {waitingApplications === 0 ? (
            <Empty>{t("noApplications")}</Empty>
          ) : data.applications.length === 0 ? null : (
            <ul className="m-0 grid list-none gap-3 p-0">
              {data.applications.map((application, index) => (
                <li
                  key={application.id}
                  className="grid gap-2.5 border-b pb-3 last:border-0 last:pb-0"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`flex size-9 flex-none items-center justify-center rounded-full font-display text-sm text-[#fcebd2] ${
                          AVATAR_TONES[index % AVATAR_TONES.length]
                        }`}
                      >
                        {initials(application.name)}
                      </span>
                      <div className="min-w-0">
                        <Link
                          to="/admin/partners/$id"
                          params={{ id: application.id }}
                          className="block truncate text-sm font-semibold hover:underline"
                        >
                          {application.name}
                        </Link>
                        <div className="truncate text-xs text-muted-foreground">
                          {application.programName} · {application.email}
                        </div>
                        <ApplicationEvidence
                          id={application.id}
                          channels={application.channels ?? []}
                          proofLinks={application.proofLinks ?? []}
                          proofFileCount={application.proofFileCount}
                        />
                      </div>
                    </div>
                    <span className="flex-none font-mono text-[11px] text-muted-foreground">
                      {formatDate(application.createdAt, locale, timeZone)}
                    </span>
                  </div>
                  {application.note ? (
                    <p className="m-0 line-clamp-2 text-[13px] leading-snug">
                      “{application.note}”
                    </p>
                  ) : null}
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
                    <PromptButton
                      label={t("decline")}
                      title={t("declineTitle", { name: application.name })}
                      description={t("declineHint")}
                      fieldLabel={t("declineReason")}
                      presets={[
                        t("declinePresets.audience"),
                        t("declinePresets.proof"),
                        t("declinePresets.policy"),
                      ]}
                      variant="outline"
                      disabled={pending}
                      onConfirm={(reason) =>
                        void run(() =>
                          setPartnerStatusFn({
                            data: {
                              id: application.id,
                              status: "rejected",
                              reason: reason || null,
                            },
                          }),
                        )
                      }
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.7fr_1fr]">
        <Card>
          {program ? (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 className="flex min-w-0 items-center gap-2.5 font-display text-[22px] leading-tight">
                  <span className="truncate">{program.name}</span>
                  <span className="font-sans text-[10px] font-bold tracking-wider text-chart-3 uppercase">
                    ● {t("live")}
                  </span>
                </h2>
                <Button asChild size="sm" variant="outline">
                  <Link to="/admin/programs">{t("editTerms")}</Link>
                </Button>
              </div>
              <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-4 border-t-[1.5px] border-foreground pt-4 md:grid-cols-4">
                {(
                  [
                    [
                      t("programCommission"),
                      program.rateType === "percent"
                        ? `${(program.rateBps ?? 0) / 100}%`
                        : formatMoney(
                            program.rateAmount ?? 0,
                            program.rateCurrency ?? "usd",
                            locale,
                          ),
                    ],
                    [
                      t("programDiscount"),
                      program.discountBps
                        ? program.discountLive
                          ? `${program.discountBps / 100}%`
                          : t("discountNotLive", { percent: program.discountBps / 100 })
                        : t("noDiscount"),
                    ],
                    [t("programWindow"), t("days", { days: program.attributionWindowDays })],
                    [t("programHold"), t("days", { days: program.holdDays })],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="flex flex-col justify-between">
                    <dt className="font-mono text-[10px] tracking-[0.1em] text-muted-foreground uppercase">
                      {label}
                    </dt>
                    <dd className="m-0 mt-1 font-display text-[26px] leading-none">{value}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-4 mb-0 text-[13px] text-muted-foreground">
                {t("programApproval")}:{" "}
                <span className="font-semibold text-foreground">
                  {data.autoApprove ? t("approvalAuto") : t("approvalManual")}
                </span>
                {" · "}
                {program.durationKind === "first_payment"
                  ? tp("firstPayment")
                  : program.durationKind === "lifetime"
                    ? tp("lifetime")
                    : tp("monthsCount", { months: Number(program.durationMonths) })}
                {program.networkListed ? ` · ${t("listed")}` : ""}
              </p>
              {otherPrograms.length > 0 ? (
                <Link
                  to="/admin/programs"
                  className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold underline underline-offset-4"
                >
                  {t("morePrograms", { count: otherPrograms.length })}
                  <ArrowRight className="size-3" aria-hidden />
                </Link>
              ) : null}
            </>
          ) : (
            <Empty>{t("noPrograms")}</Empty>
          )}
        </Card>
        <section className="flex min-w-0 flex-col gap-3.5 rounded-[20px] bg-secondary p-5 text-secondary-foreground">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-[22px] leading-tight">{t("nextPayout")}</h2>
            <span className="font-mono text-[11px] text-muted-foreground">
              {data.nextPayoutOn
                ? t("payoutOn", { date: formatDate(data.nextPayoutOn, locale, "UTC") })
                : t("payoutManual")}
            </span>
          </div>
          <div className="font-display text-[38px] leading-none tabular-nums">
            <MoneyTotal total={data.owed.approved} />
          </div>
          <p className="m-0 text-[13px] text-muted-foreground">
            {data.payoutBlockedCount > 0
              ? t("readyToPayBreakdown", {
                  ready: data.payoutReadyCount,
                  blocked: data.payoutBlockedCount,
                })
              : t("readyToPay")}
          </p>
          <ul className="m-0 grid list-none gap-2 rounded-2xl bg-card p-3.5 text-sm text-card-foreground">
            <li className="flex justify-between gap-2">
              {t("stillInHold")}
              <MoneyTotal total={data.owed.pending} className="font-semibold" />
            </li>
            <li className="flex justify-between gap-2">
              {t("paidToDate")}
              <MoneyTotal total={data.owed.paid} className="font-semibold" />
            </li>
          </ul>
          <Link
            to="/admin/payouts"
            className="inline-flex w-fit items-center gap-1.5 border-b border-foreground pb-0.5 text-xs font-semibold"
          >
            {t("openPayouts")}
            <ArrowRight className="size-3" aria-hidden />
          </Link>
        </section>
      </div>

      <Card className="mt-4">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-[22px] leading-tight">{t("topPartners")}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{t("topPartnersHint")}</p>
          </div>
          <Button asChild size="sm" variant="outline">
            <Link to="/admin/analytics">{t("allAnalytics")}</Link>
          </Button>
        </div>
        {data.topPartners.length === 0 ? (
          <Empty>{t("noPartnersYet")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("partner")}</TableHead>
                <TableHead>{t("program")}</TableHead>
                <TableHead className="text-right">{t("tableClicks")}</TableHead>
                <TableHead className="text-right">{t("tableCustomers")}</TableHead>
                <TableHead className="text-right">{t("tableConversion")}</TableHead>
                <TableHead className="text-right">{t("tableRevenue")}</TableHead>
                <TableHead className="text-right">{t("tableCommission")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.topPartners.map((partner, index) => {
                const hasMoney = partner.money.length > 0;
                return (
                  <TableRow key={partner.id}>
                    <TableCell>
                      <Link
                        to="/admin/partners/$id"
                        params={{ id: partner.id }}
                        className="flex items-center gap-2.5 font-medium hover:underline"
                      >
                        <span className="w-5 font-mono text-[11px] text-muted-foreground">
                          {String(index + 1).padStart(2, "0")}
                        </span>
                        <span
                          className={`flex size-7 flex-none items-center justify-center rounded-full font-display text-xs text-[#fcebd2] ${
                            AVATAR_TONES[index % AVATAR_TONES.length]
                          }`}
                        >
                          {initials(partner.name)}
                        </span>
                        {partner.name}
                      </Link>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{partner.programName}</TableCell>
                    <TableCell className="text-right tabular-nums">{partner.clicks}</TableCell>
                    <TableCell className="text-right tabular-nums">{partner.customers}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {partner.visits > 0
                        ? `${((partner.customers / partner.visits) * 100).toFixed(2)}%`
                        : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      {hasMoney ? <MoneyTotal total={partner.total.revenue} /> : "—"}
                    </TableCell>
                    <TableCell className="text-right font-semibold">
                      {hasMoney ? <MoneyTotal total={partner.total.commission} /> : "—"}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}

const MAX_EVIDENCE_LINKS = 4;

const linkHost = (url: string): string => {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** The applicant's channels and proof links, inline, so most applications can be decided here. */
function ApplicationEvidence({
  id,
  channels,
  proofLinks,
  proofFileCount,
}: {
  id: string;
  channels: PartnerChannel[];
  proofLinks: PartnerProofLink[];
  proofFileCount: number;
}) {
  const t = useTranslations("overview");
  const tk = useTranslations("partnerProfile.channelKinds");
  const links = [
    ...channels.map((channel) => ({
      url: channel.url,
      label: `${tk(channel.kind)}${channel.followers ? ` · ${channel.followers}` : ""}`,
    })),
    ...proofLinks.map((proof) => ({ url: proof.url, label: proof.label || linkHost(proof.url) })),
  ];
  if (links.length === 0 && proofFileCount === 0) return null;
  const hidden = Math.max(0, links.length - MAX_EVIDENCE_LINKS) + proofFileCount;
  return (
    <ul className="m-0 mt-1.5 flex list-none flex-wrap gap-1.5 p-0 text-[11px]">
      {links.slice(0, MAX_EVIDENCE_LINKS).map((link) => (
        <li key={link.url} className="min-w-0">
          <a
            href={link.url}
            target="_blank"
            rel="noreferrer noopener"
            title={link.url}
            className="inline-flex max-w-56 items-center gap-1 truncate rounded-full border px-2 py-0.5 hover:border-primary/50 hover:text-primary"
          >
            <span className="truncate">{link.label}</span>
            <ExternalLink className="size-3 flex-none" aria-hidden />
          </a>
        </li>
      ))}
      {hidden > 0 ? (
        <li>
          <Link
            to="/admin/partners/$id"
            params={{ id }}
            className="inline-flex rounded-full px-1 py-0.5 font-medium text-primary hover:underline"
          >
            {t("applicationMore", { count: hidden })}
          </Link>
        </li>
      ) : null}
    </ul>
  );
}

/** Stays on the overview until a partner's link can actually earn. */
function NotReadyAlert({
  readiness,
}: {
  readiness: {
    stripeDone: boolean;
    appleDone: boolean;
    googlePlayDone: boolean;
    revenueCatDone: boolean;
    billingDone: boolean;
    installDone: boolean;
    attributionDone: boolean;
    mobileEventsDone: boolean;
  };
}) {
  const t = useTranslations("overview");
  const tl = useTranslations("onboarding.admin.launch.readiness");
  const mobile = readiness.revenueCatDone || readiness.appleDone || readiness.googlePlayDone;
  const connectedNames = [
    readiness.stripeDone && "Stripe",
    readiness.revenueCatDone && "RevenueCat",
    readiness.appleDone && "Apple App Store",
    readiness.googlePlayDone && "Google Play",
  ].filter((name): name is string => Boolean(name));
  const items = [
    {
      key: "billing",
      label: readiness.billingDone
        ? tl("billing", { providers: connectedNames.join(" · ") })
        : tl("billingMissing"),
      done: readiness.billingDone,
    },
    ...(readiness.stripeDone || !readiness.billingDone
      ? [
          { key: "install", label: tl("install"), done: readiness.installDone },
          { key: "attribution", label: tl("attribution"), done: readiness.attributionDone },
        ]
      : []),
    ...(mobile
      ? [
          { key: "mobileEvents", label: tl("mobileEvents"), done: readiness.mobileEventsDone },
          ...(readiness.stripeDone
            ? []
            : [
                {
                  key: "mobileAttribution",
                  label: tl("mobileAttribution"),
                  done: readiness.attributionDone,
                },
              ]),
        ]
      : []),
  ];
  // App-only: the setup wizard's tracking step has the app code and the test code.
  const mobileTest = mobile && !readiness.stripeDone && readiness.billingDone;
  const target = !readiness.billingDone ? "/admin/stripe" : "/admin/install";
  return (
    <div
      role="alert"
      className="mb-4 flex flex-wrap items-start justify-between gap-4 rounded-xl border border-chart-2/50 bg-chart-2/10 p-4"
    >
      <div className="flex min-w-0 gap-3">
        <AlertTriangle className="mt-0.5 size-5 flex-none" aria-hidden />
        <div className="min-w-0">
          <p className="text-sm font-semibold">{t("notReadyTitle")}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("notReadyHint")}</p>
          <ul className="m-0 mt-2 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs">
            {items.map((item) => (
              <li key={item.key} className="flex items-center gap-1.5">
                {item.done ? (
                  <Check className="size-3.5 text-chart-3" aria-hidden />
                ) : (
                  <Circle className="size-3.5 text-muted-foreground" aria-hidden />
                )}
                {item.label}
              </li>
            ))}
          </ul>
        </div>
      </div>
      <Button asChild size="sm">
        <Link
          {...(mobileTest
            ? { to: "/admin/onboarding", search: { step: "install" } }
            : { to: target })}
        >
          {t("notReadyCta")}
          <ArrowRight className="size-4" aria-hidden />
        </Link>
      </Button>
    </div>
  );
}
