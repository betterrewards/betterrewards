import { createFileRoute } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { Card, Empty, Money, PageHeader, StatusBadge } from "~/components/kit";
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
import { formatDate, useDisplayTimeZone } from "~/lib/format";
import { getPortal } from "~/server/fns/portal";

export const Route = createFileRoute("/portal/payouts")({
  validateSearch: z.object({ program: z.string().max(64).optional() }),
  loaderDeps: ({ search }) => ({ program: search.program }),
  loader: ({ deps }) => getPortal({ data: deps }).catch(() => null),
  component: PortalPayouts,
});

/** How you get paid, and the payouts that already happened. */
function PortalPayouts() {
  const t = useTranslations("portal");
  const tn = useTranslations("nav");
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const data = Route.useLoaderData();

  if (!data) return <NoMembership />;
  const balances = data.overview?.balances ?? [];
  return (
    <>
      <PageHeader
        title={tn("payouts")}
        description={data.program.name}
        actions={<ProgramSwitcher data={data} to="/portal/payouts" />}
      />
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
          <p data-testid="next-payout" className="mt-4 text-sm">
            {data.nextPayoutOn
              ? t("nextPayoutOn", { date: new Date(data.nextPayoutOn).toISOString().slice(0, 10) })
              : t("nextPayoutManual")}
          </p>
          {!data.payee ? (
            <p className="mt-1 text-sm text-destructive">{t("payeeNeededForPayout")}</p>
          ) : null}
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
                      {formatDate(payout.paidAt ?? payout.createdAt, locale, timeZone)}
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
      <PayeeCard data={data} />
    </>
  );
}
