import type { BillingProvider } from "../../lib/provider-ids";
import {
  billingProviderInfo,
  hasReadyTracking,
  primaryBillingProvider,
  readyBillingProviders,
} from "~/lib/billing-providers";
import { createFileRoute, getRouteApi, Link } from "@tanstack/react-router";
import { AlertTriangle, ArrowRight, Check, Circle, ExternalLink, Plus } from "lucide-react";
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
import {
  formatConversion,
  formatDate,
  formatMoney,
  percentChange,
  useDisplayTimeZone,
} from "~/lib/format";
import type { PartnerChannel, PartnerProofLink } from "~/lib/onboarding";
import { cn } from "~/lib/utils";
import { getOverview, setPartnerStatusFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/")({
  loader: () => getOverview(),
  component: Overview,
});

const adminRoute = getRouteApi("/admin");

function initials(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function Overview() {
  const t = useTranslations("overview");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const data = Route.useLoaderData();
  const { viewer } = adminRoute.useLoaderData();
  const { run, pending } = useAction();

  // Totals are in the report currency; amounts it cannot convert follow them.
  const reportCurrency = data.reportCurrency.currency;
  const money = (amount: number) => formatMoney(amount, reportCurrency, locale);
  const revenue30 = data.revenue30.amount;
  const averageSale = data.sales30 > 0 ? Math.round(revenue30 / data.sales30) : 0;
  const commissionShare =
    revenue30 > 0 ? `${((data.commission30.amount / revenue30) * 100).toFixed(1)}%` : "0%";
  const waitingApplications = data.pendingPartners;
  const connectedBilling = readyBillingProviders(data.billingConnected).map(
    (provider) => billingProviderInfo(provider).shortLabel,
  );
  const billingLinkTo = billingProviderInfo(
    primaryBillingProvider(data.billingConnected),
  ).adminPath;

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="type-page text-foreground">
            {data.businessName ? t("title", { name: data.businessName }) : t("titleNoName")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("period", {
              from: formatDate(data.periodFrom, locale, "UTC"),
              to: formatDate(data.periodTo, locale, "UTC"),
            })}
          </p>
          <ReportCurrencyNote report={data.reportCurrency} audience="admin" className="mt-1" />
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {connectedBilling.length === 0 ? (
            <Link
              to={billingLinkTo}
              className="relative hit-44 inline-flex items-center gap-2 rounded-sm border bg-card px-3 py-1.5 text-xs text-muted-foreground transition-colors outline-none hover:border-primary/40 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <span className="size-1.5 rounded-full bg-warning" aria-hidden />
              {t("billingMissing")}
            </Link>
          ) : null}
          <Button asChild variant={data.readiness.launchReady ? "default" : "outline"}>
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
        <>
          {data.readiness.billingLive ? null : (
            <div
              role="status"
              className="mb-4 flex flex-wrap items-start justify-between gap-4 rounded-xl border border-warning/40 bg-warning-soft p-4 text-sm"
            >
              <div className="flex min-w-0 gap-3">
                <AlertTriangle className="mt-0.5 size-5 flex-none" aria-hidden />
                <div>
                  <p className="m-0 font-semibold">{t("testModeTitle")}</p>
                  <p className="m-0 mt-1 text-muted-foreground">{t("testModeHint")}</p>
                </div>
              </div>
              <Button asChild size="sm">
                <Link to={billingLinkTo}>{t("testModeCta")}</Link>
              </Button>
            </div>
          )}
          <SetupChecklist steps={data.checklist} scope="admin" />
        </>
      )}
      {viewer.role === "owner" ? <ProductPageReminder missing={data.productPageMissing} /> : null}
      {data.jobsHealth && (data.jobsHealth.backlogged > 0 || data.jobsHealth.failed > 0) ? (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2.5 rounded-xl border border-warning/40 bg-warning-soft px-4 py-3 text-sm"
        >
          <AlertTriangle className="mt-0.5 size-4 flex-none text-warning" aria-hidden />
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
          value={<MoneyTotal total={data.revenue30} />}
          trend={{
            change: percentChange(revenue30, data.revenuePrevious.amount),
            label: t("vsPrevious"),
          }}
        />
        <Stat
          label={t("verifiedSales")}
          value={data.sales30}
          hint={t("averageSale", { amount: money(averageSale) })}
        />
        <Stat
          label={t("activePartners")}
          value={data.activePartners}
          hint={t("joinedThisMonth", { count: data.joinedPartners })}
        />
        <Stat
          label={t("commissionAccrued")}
          value={<MoneyTotal total={data.commission30} />}
          hint={t("ofRevenue", { rate: commissionShare })}
        />
      </div>

      {/* Applications take the chart's side only while some are waiting. */}
      <div
        className={cn(
          "mt-4 grid gap-4",
          waitingApplications > 0 ? "lg:grid-cols-[1.7fr_1fr]" : undefined,
        )}
      >
        <Card className="flex flex-col">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="type-section">{t("revenueVsCommission")}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">{t("dailyFromStripe")}</p>
            </div>
            <span className="flex items-center gap-4 text-xs">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-xs bg-chart-3" aria-hidden />
                {t("revenueLegend")}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-[3px] w-3.5 rounded-full bg-chart-1" aria-hidden />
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
        {waitingApplications > 0 ? (
          <Card
            title={t("applications")}
            actions={
              <span className="rounded-sm bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-foreground">
                {t("waiting", { count: waitingApplications })}
              </span>
            }
          >
            {data.applications.length === 0 ? null : (
              <ul className="m-0 grid list-none gap-3 p-0">
                {data.applications.map((application) => (
                  <li
                    key={application.id}
                    className="grid gap-2.5 border-b pb-3 last:border-0 last:pb-0"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex size-9 flex-none items-center justify-center rounded-full font-display text-sm bg-secondary text-foreground">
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
                      <span className="flex-none font-mono text-xs text-muted-foreground">
                        {formatDate(application.createdAt, locale, timeZone)}
                      </span>
                    </div>
                    {application.note ? (
                      <p className="m-0 line-clamp-2 text-sm leading-snug">“{application.note}”</p>
                    ) : null}
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        loading={pending}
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
                        confirmLabel={t("declineTitle", { name: application.name })}
                        fieldLabel={t("declineReason")}
                        presets={[
                          t("declinePresets.audience"),
                          t("declinePresets.proof"),
                          t("declinePresets.policy"),
                        ]}
                        variant="danger"
                        loading={pending}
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
        ) : null}
      </div>

      {data.payoutReadyCount > 0 || data.owed.approved.amount > 0 ? (
        <section className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-5 py-4 text-card-foreground">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="type-section">{t("nextPayout")}</h2>
            <span className="type-number">
              <MoneyTotal total={data.owed.approved} />
            </span>
            <span className="text-xs text-muted-foreground">
              {data.nextPayoutOn
                ? t("payoutOn", { date: formatDate(data.nextPayoutOn, locale, "UTC") })
                : t("payoutManual")}
              {" · "}
              {data.payoutBlockedCount > 0
                ? t("readyToPayBreakdown", {
                    ready: data.payoutReadyCount,
                    blocked: data.payoutBlockedCount,
                  })
                : t("readyToPay")}
            </span>
          </div>
          <Link
            to="/admin/payouts"
            className="inline-flex w-fit items-center gap-1.5 text-xs font-semibold underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-foreground"
          >
            {t("openPayouts")}
            <ArrowRight className="size-3" aria-hidden />
          </Link>
        </section>
      ) : null}

      <Card className="mt-4">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="type-section">{t("topPartners")}</h2>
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
                        <span className="w-6 font-mono text-xs text-muted-foreground">
                          {String(index + 1).padStart(2, "0")}
                        </span>
                        <span className="flex size-7 flex-none items-center justify-center rounded-full font-display text-xs bg-secondary text-foreground">
                          {initials(partner.name)}
                        </span>
                        {partner.name}
                      </Link>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{partner.programName}</TableCell>
                    <TableCell className="text-right tabular-nums">{partner.clicks}</TableCell>
                    <TableCell className="text-right tabular-nums">{partner.customers}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatConversion(partner.linkCustomers, partner.visits)}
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
    <ul className="m-0 mt-1.5 flex list-none flex-wrap gap-1.5 p-0 text-xs">
      {links.slice(0, MAX_EVIDENCE_LINKS).map((link) => (
        <li key={link.url} className="min-w-0">
          <a
            href={link.url}
            target="_blank"
            rel="noreferrer noopener"
            title={link.url}
            className="relative hit-44 inline-flex max-w-56 items-center gap-1 truncate rounded-sm border px-2 py-0.5 outline-none hover:border-primary/50 hover:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50"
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
            className="inline-flex rounded-sm px-1 py-0.5 font-medium text-primary hover:underline"
          >
            {t("applicationMore", { count: hidden })}
          </Link>
        </li>
      ) : null}
    </ul>
  );
}

/** Until the product page has a picture and a tagline: without them it gives partners little to go by. */
function ProductPageReminder({ missing }: { missing: { images: boolean; tagline: boolean } }) {
  const t = useTranslations("overview");
  if (!missing.images && !missing.tagline) return null;
  return (
    <section className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-5 py-4 text-card-foreground">
      <div className="min-w-0">
        <h2 className="text-sm font-semibold">
          {t(
            missing.images && missing.tagline
              ? "productPageBoth"
              : missing.images
                ? "productPageImages"
                : "productPageTagline",
          )}
        </h2>
        <p className="mt-0.5 text-xs text-muted-foreground">{t("productPageHint")}</p>
      </div>
      <Button asChild size="sm" variant="outline">
        <Link to="/admin/product-page">{t("productPageCta")}</Link>
      </Button>
    </section>
  );
}

/** Stays on the overview until a partner's link can actually earn. */
function NotReadyAlert({
  readiness,
}: {
  readiness: {
    billingProviders: Record<BillingProvider, boolean>;
    billingDone: boolean;
    installDone: boolean;
    attributionDone: boolean;
    mobileEventsDone: boolean;
  };
}) {
  const t = useTranslations("overview");
  const tl = useTranslations("onboarding.admin.launch.readiness");
  const bp = readiness.billingProviders;
  const web = hasReadyTracking(bp, "web");
  const mobile = hasReadyTracking(bp, "app");
  const connectedNames = readyBillingProviders(bp).map(
    (provider) => billingProviderInfo(provider).label,
  );
  const items = [
    {
      key: "billing",
      label: readiness.billingDone
        ? tl("billing", { providers: connectedNames.join(" · ") })
        : tl("billingMissing"),
      done: readiness.billingDone,
    },
    ...(web || !readiness.billingDone
      ? [
          { key: "install", label: tl("install"), done: readiness.installDone },
          { key: "attribution", label: tl("attribution"), done: readiness.attributionDone },
        ]
      : []),
    ...(mobile
      ? [
          { key: "mobileEvents", label: tl("mobileEvents"), done: readiness.mobileEventsDone },
          ...(web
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
  const mobileTest = mobile && !web && readiness.billingDone;
  // Not connected yet: the Integrations pages, whose menu lists every provider.
  const target = readiness.billingDone
    ? "/admin/install"
    : billingProviderInfo(primaryBillingProvider(bp)).adminPath;
  return (
    <div
      role="alert"
      className="mb-4 flex flex-wrap items-start justify-between gap-4 rounded-xl border border-warning/40 bg-warning-soft p-4"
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
                  <Check className="size-3.5 text-success-foreground" aria-hidden />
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
