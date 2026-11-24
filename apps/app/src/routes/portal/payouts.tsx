import { createFileRoute, Link } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { EntriesTable } from "~/components/entries-table";
import { Card, Empty, Money, PageHeader, StatusBadge } from "~/components/kit";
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

/**
 * Earnings: the balance, when the money still in hold is paid, every commission and the
 * payouts that already happened. The payout method itself lives on the account page.
 */
function PortalPayouts() {
  const t = useTranslations("portal");
  const tn = useTranslations("nav");
  const tc = useTranslations("common");
  const locale = useLocale();
  const data = Route.useLoaderData();

  if (!data) return <NoMembership />;
  const balances = data.overview?.balances ?? [];
  const owed = balances.some((balance) => balance.pending > 0 || balance.approved > 0);
  const hasPayable = balances.some((balance) => balance.approved > 0);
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
            <ul className="grid gap-4 sm:grid-cols-3">
              {balances.map((balance) => {
                const minimum = data.overview?.payoutMinimums[balance.currency] ?? 0;
                return (
                  <li key={balance.currency} className="contents">
                    <div data-testid="payable-balance">
                      <div className="text-xs text-muted-foreground">{t("payable")}</div>
                      <Money
                        amount={balance.approved}
                        currency={balance.currency}
                        className="font-display text-2xl"
                      />
                      {minimum > 0 ? (
                        <div className="mt-1 text-xs text-muted-foreground">
                          {balance.approved >= minimum ? (
                            t("minimumReached")
                          ) : (
                            <>
                              {t("toMinimum")}{" "}
                              <Money
                                amount={minimum - balance.approved}
                                currency={balance.currency}
                              />
                            </>
                          )}
                        </div>
                      ) : null}
                    </div>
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
          {hasPayable || !upcoming ? (
            <p data-testid="next-payout" className="mt-4 text-sm">
              {data.nextPayoutOn
                ? t("nextPayoutOn", { date: formatDate(data.nextPayoutOn, locale, "UTC") })
                : t("nextPayoutManual")}
            </p>
          ) : null}
          {upcoming ? (
            <p
              data-testid="upcoming-payout"
              className={hasPayable ? "mt-1 text-sm text-muted-foreground" : "mt-4 text-sm"}
            >
              {upcoming.paidOn
                ? t("upcomingLine", {
                    amount: formatMoney(upcoming.amount, upcoming.currency, locale),
                    payable: formatDate(upcoming.payableOn, locale, "UTC"),
                    paid: formatDate(upcoming.paidOn, locale, "UTC"),
                  })
                : t("upcomingLineManual", {
                    amount: formatMoney(upcoming.amount, upcoming.currency, locale),
                    payable: formatDate(upcoming.payableOn, locale, "UTC"),
                  })}
              {upcoming.belowMinimum
                ? ` ${t("upcomingBelowMinimum", {
                    minimum: formatMoney(upcoming.minimum, upcoming.currency, locale),
                  })}`
                : ""}
            </p>
          ) : null}
        </Card>
      ) : null}
      {data.overview ? (
        <Card title={tn("commissions")} className="mb-4">
          <EntriesTable entries={data.entries} showPartner={false} />
        </Card>
      ) : null}
      {data.overview ? (
        <Card title={t("payouts")}>
          {data.overview.payouts.length === 0 ? (
            <Empty>{t("noPayouts")}</Empty>
          ) : (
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
                    <TableCell className="font-mono text-xs">{payout.reference ?? "—"}</TableCell>
                    <TableCell className="text-right">
                      <a
                        href={`/api/payouts/${payout.id}/statement`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs underline underline-offset-4"
                      >
                        {t("viewStatement")}
                      </a>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
      ) : (
        <Card>
          <Empty>{data.partner.status === "rejected" ? t("rejected") : t("pendingReview")}</Empty>
        </Card>
      )}
    </>
  );
}
