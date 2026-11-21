import { createFileRoute } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { EntriesTable } from "~/components/entries-table";
import {
  Card,
  ClicksChart,
  CopyField,
  Empty,
  Money,
  PageHeader,
  Stat,
  StatusBadge,
} from "~/components/kit";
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

export const Route = createFileRoute("/portal/")({
  loader: () => getPortal().catch(() => null),
  component: PortalPage,
});

function PortalPage() {
  const t = useTranslations("portal");
  const tp = useTranslations("programs");
  const tc = useTranslations("common");
  const tn = useTranslations("nav");
  const locale = useLocale();
  const data = Route.useLoaderData();

  if (!data)
    return (
      <Card>
        <Empty>{t("noProfile")}</Empty>
      </Card>
    );
  if (!data.overview) {
    return (
      <Card>
        <Empty>{data.partner.status === "rejected" ? t("rejected") : t("pendingReview")}</Empty>
      </Card>
    );
  }
  const { overview, program } = data;
  const rate =
    "rateType" in program && program.rateType === "percent"
      ? `${(program.rateBps ?? 0) / 100}%`
      : "rateAmount" in program
        ? formatMoney(program.rateAmount ?? 0, program.rateCurrency ?? "usd", locale)
        : "";

  return (
    <>
      <PageHeader title={t("title")} description={program.name} />
      {data.partner.status === "suspended" ? (
        <div className="mb-4">
          <StatusBadge state="suspended" />
        </div>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label={t("clicks")} value={overview.clicks} />
        <Stat label={t("customers")} value={overview.referrals} />
        <Stat
          label={t("earnings")}
          value={
            overview.balances.length === 0
              ? "—"
              : overview.balances.map((b) => (
                  <div key={b.currency} className="text-base">
                    <Money amount={b.pending + b.approved + b.paid} currency={b.currency} />
                  </div>
                ))
          }
        />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title={t("yourLink")}>
          <div className="grid gap-2">
            {data.links ? <CopyField value={data.links.via} /> : <Empty>{tc("none")}</Empty>}
            {data.links?.short ? (
              <>
                <div className="text-xs text-muted-foreground">{t("shortLink")}</div>
                <CopyField value={data.links.short} />
              </>
            ) : null}
            {overview.promotionCodes
              .filter((p) => p.active)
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
              <li className="text-muted-foreground">{t("holdNote", { days: program.holdDays })}</li>
            </ul>
          ) : null}
        </Card>
      </div>
      <Card title={tc("amount")} className="mt-4">
        <ClicksChart data={overview.daily} />
      </Card>
      <Card title={tn("commissions")} className="mt-4">
        <EntriesTable entries={data.entries} showPartner={false} />
      </Card>
      <Card title={t("payouts")} className="mt-4">
        {overview.payouts.length === 0 ? (
          <Empty>{t("noPayouts")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tc("created")}</TableHead>
                <TableHead className="text-right">{tc("amount")}</TableHead>
                <TableHead>{tc("status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.payouts.map((payout) => (
                <TableRow key={payout.id}>
                  <TableCell>{formatDate(payout.paidAt ?? payout.createdAt, locale)}</TableCell>
                  <TableCell className="text-right">
                    <Money amount={payout.amount} currency={payout.currency} />
                  </TableCell>
                  <TableCell>
                    <StatusBadge state={payout.status} />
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
