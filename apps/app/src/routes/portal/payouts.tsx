import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { EntriesTable } from "~/components/entries-table";
import { Card, ChartTabs, Empty, Money, PageHeader, StatusBadge } from "~/components/kit";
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
import { formatDate, formatMoney } from "~/lib/format";
import { getPortal } from "~/server/fns/portal";

export const Route = createFileRoute("/portal/payouts")({
  validateSearch: z.object({ program: z.string().max(64).optional() }),
  loaderDeps: ({ search }) => ({ program: search.program }),
  loader: ({ deps }) => getPortal({ data: deps }).catch(() => null),
  component: PortalPayouts,
});

const ENTRY_FILTERS = [
  { key: "all", label: "filterAll" },
  { key: "pending", label: "filterPending" },
  { key: "approved", label: "filterPayable" },
  { key: "paid", label: "filterPaid" },
  { key: "void", label: "filterVoid" },
] as const;

/**
 * Earnings: the balance, when the money still in hold is paid, payouts that already happened,
 * and every commission. The payout method itself lives on the account page.
 */
function PortalPayouts() {
  const t = useTranslations("portal");
  const tn = useTranslations("nav");
  const tc = useTranslations("common");
  const locale = useLocale();
  const data = Route.useLoaderData();
  const [entryFilter, setEntryFilter] = useState<(typeof ENTRY_FILTERS)[number]["key"]>("all");
  const statementLink = (id: string) => (
    <a
      href={`/api/payouts/${id}/statement`}
      target="_blank"
      rel="noreferrer"
      title={t("viewStatementHint")}
      className="flex-none text-xs underline underline-offset-4"
    >
      {t("viewStatement")}
    </a>
  );

  if (!data) return <NoMembership />;
  const balances = data.overview?.balances ?? [];
  const processingByCurrency = new Map<string, number>();
  for (const payout of data.overview?.payouts ?? []) {
    if (payout.status !== "pending" && payout.status !== "submitted") continue;
    processingByCurrency.set(
      payout.currency,
      (processingByCurrency.get(payout.currency) ?? 0) + payout.amount,
    );
  }
  const hasProcessing = [...processingByCurrency.values()].some((amount) => amount > 0);
  const owed = balances.some((balance) => balance.pending > 0 || balance.approved > 0);
  const hasPayable = balances.some(
    (balance) =>
      Math.max(0, balance.approved - (processingByCurrency.get(balance.currency) ?? 0)) > 0,
  );
  const upcoming = data.upcoming;
  return (
    <>
      <PageHeader
        title={tn("earnings")}
        description={data.program.name}
        actions={<ProgramSwitcher data={data} to="/portal/payouts" />}
      />
      {!data.payee && owed ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <span>{t("payeeMissing")}</span>
          <Button asChild size="sm">
            <Link to="/portal/account" search={{ tab: "payout" }}>
              {t("payoutMethodCta")}
            </Link>
          </Button>
        </div>
      ) : data.payee ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-sm">
          <div className="min-w-0">
            <span className="text-muted-foreground">{t("payoutMethodSummary")}: </span>
            <span className="font-medium">{t(`methods.${data.payee.method}`)}</span>
            {data.payee.details ? (
              <span className="text-muted-foreground"> · {data.payee.details}</span>
            ) : null}
          </div>
          <Button asChild size="sm" variant="outline">
            <Link to="/portal/account" search={{ tab: "payout" }}>
              {t("payoutMethodEdit")}
            </Link>
          </Button>
        </div>
      ) : (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/30 px-4 py-3 text-sm">
          <span className="text-muted-foreground">
            <strong className="font-medium text-foreground">{t("payoutMethodSummary")}:</strong>{" "}
            {t("payoutMethodNotSet")}
          </span>
          <Button asChild size="sm" variant="outline">
            <Link to="/portal/account" search={{ tab: "payout" }}>
              {t("payoutMethodCta")}
            </Link>
          </Button>
        </div>
      )}
      {data.overview ? (
        <Card title={t("nextPayoutTitle")} className="mb-4">
          {balances.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noBalanceYet")}</p>
          ) : (
            <ul
              className={hasProcessing ? "grid gap-4 sm:grid-cols-4" : "grid gap-4 sm:grid-cols-3"}
            >
              {balances.map((balance) => {
                const minimum = data.overview?.payoutMinimums[balance.currency] ?? 0;
                const processing = processingByCurrency.get(balance.currency) ?? 0;
                const unbatchedPayable = Math.max(0, balance.approved - processing);
                return (
                  <li key={balance.currency} className="contents">
                    <div data-testid="payable-balance">
                      <div className="text-xs text-muted-foreground">{t("payable")}</div>
                      <Money
                        amount={unbatchedPayable}
                        currency={balance.currency}
                        className="font-display text-2xl"
                      />
                      {minimum > 0 ? (
                        <div className="mt-1 text-xs text-muted-foreground">
                          {unbatchedPayable >= minimum ? (
                            t("minimumReached")
                          ) : (
                            <>
                              {t("toMinimum")}{" "}
                              <Money
                                amount={minimum - unbatchedPayable}
                                currency={balance.currency}
                              />
                            </>
                          )}
                        </div>
                      ) : null}
                    </div>
                    {hasProcessing ? (
                      <div data-testid="processing-balance">
                        <div className="text-xs text-muted-foreground">{t("inPayout")}</div>
                        <Money
                          amount={processing}
                          currency={balance.currency}
                          className="font-display text-2xl"
                        />
                      </div>
                    ) : null}
                    <div>
                      <div className="text-xs text-muted-foreground">{t("inHold")}</div>
                      <Money
                        amount={balance.pending}
                        currency={balance.currency}
                        className="font-display text-2xl"
                      />
                    </div>
                    <div>
                      <div className="text-xs text-muted-foreground">{t("paidShort")}</div>
                      <Money
                        amount={balance.paid}
                        currency={balance.currency}
                        className="font-display text-2xl"
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {hasProcessing && !hasPayable ? (
            <p data-testid="processing-payout" className="mt-4 text-sm">
              {t("processingBalanceNote")}
            </p>
          ) : hasPayable || !upcoming ? (
            <p data-testid="next-payout" className="mt-4 text-sm">
              {data.nextPayoutOn
                ? t("nextPayoutOn", { date: formatDate(data.nextPayoutOn, locale, "UTC") })
                : t("nextPayoutManual")}
            </p>
          ) : null}
          {data.payoutEstimate ? (
            <p className="mt-1 text-xs text-muted-foreground tabular-nums">
              {t("payoutEstimate", {
                amount: formatMoney(
                  data.payoutEstimate.amount,
                  data.payoutEstimate.currency,
                  locale,
                ),
                date: data.payoutEstimate.rateDate ?? "",
              })}
            </p>
          ) : null}
          {upcoming ? (
            <p
              data-testid="upcoming-payout"
              className={
                hasPayable
                  ? "mt-1 text-sm text-muted-foreground tabular-nums"
                  : "mt-4 text-sm tabular-nums"
              }
            >
              {upcoming.belowMinimum
                ? t("upcomingLineBelowMinimum", {
                    amount: formatMoney(upcoming.amount, upcoming.currency, locale),
                    payable: formatDate(upcoming.payableOn, locale, "UTC"),
                    minimum: formatMoney(upcoming.minimum, upcoming.currency, locale),
                  })
                : upcoming.paidOn
                  ? t("upcomingLine", {
                      amount: formatMoney(upcoming.amount, upcoming.currency, locale),
                      payable: formatDate(upcoming.payableOn, locale, "UTC"),
                      paid: formatDate(upcoming.paidOn, locale, "UTC"),
                    })
                  : t("upcomingLineManual", {
                      amount: formatMoney(upcoming.amount, upcoming.currency, locale),
                      payable: formatDate(upcoming.payableOn, locale, "UTC"),
                    })}
            </p>
          ) : null}
        </Card>
      ) : null}
      {data.overview ? (
        <Card title={t("payouts")} className="mb-4">
          {data.overview.payouts.length === 0 ? (
            <Empty>{t("noPayouts")}</Empty>
          ) : (
            <>
              {/* A table from md up; below it, one card per payout with the amount in view. */}
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{tc("created")}</TableHead>
                      <TableHead className="text-right">{tc("amount")}</TableHead>
                      <TableHead>{tc("status")}</TableHead>
                      <TableHead>{t("reference")}</TableHead>
                      <TableHead className="text-right">{t("statement")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.overview.payouts.map((payout) => (
                      <TableRow key={payout.id}>
                        <TableCell>
                          {formatDate(payout.paidAt ?? payout.createdAt, locale, "UTC")}
                        </TableCell>
                        <TableCell className="text-right">
                          <Money amount={payout.amount} currency={payout.currency} />
                        </TableCell>
                        <TableCell>
                          <StatusBadge state={payout.status} />
                          {payout.error ? (
                            <div className="mt-1 text-xs text-destructive">{payout.error}</div>
                          ) : null}
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {payout.reference ?? "—"}
                        </TableCell>
                        <TableCell className="text-right">{statementLink(payout.id)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <ul className="m-0 grid list-none p-0 md:hidden">
                {data.overview.payouts.map((payout) => (
                  <li
                    key={payout.id}
                    className="grid gap-1.5 border-b py-3 first:pt-0 last:border-0 last:pb-0"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <StatusBadge state={payout.status} />
                        <div className="mt-1 text-xs text-muted-foreground">
                          {formatDate(payout.paidAt ?? payout.createdAt, locale, "UTC")}
                        </div>
                      </div>
                      <Money
                        amount={payout.amount}
                        currency={payout.currency}
                        className="flex-none font-semibold"
                      />
                    </div>
                    {payout.error ? (
                      <div className="text-xs text-destructive">{payout.error}</div>
                    ) : null}
                    <div className="flex items-center justify-between gap-3 text-xs">
                      <span className="min-w-0 truncate font-mono text-muted-foreground">
                        {payout.reference ? `${t("reference")}: ${payout.reference}` : null}
                      </span>
                      {statementLink(payout.id)}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      ) : null}
      {data.overview ? (
        <Card
          title={tn("commissions")}
          actions={
            <ChartTabs
              value={entryFilter}
              onChange={setEntryFilter}
              options={ENTRY_FILTERS.map((option) => ({
                key: option.key,
                label: t(option.label),
              }))}
            />
          }
        >
          <EntriesTable
            key={entryFilter}
            entries={
              entryFilter === "all"
                ? data.entries
                : data.entries.filter((entry) => entry.state === entryFilter)
            }
            showPartner={false}
            pageSize={15}
          />
        </Card>
      ) : (
        <Card>
          <Empty>{data.partner.status === "rejected" ? t("rejected") : t("pendingReview")}</Empty>
        </Card>
      )}
    </>
  );
}
