import { createFileRoute } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { Card, Empty, Money, PageHeader, StatusBadge } from "~/components/kit";
import { PayeeCard, ProgramSwitcher } from "~/components/portal";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDate } from "~/lib/format";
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
  const data = Route.useLoaderData();

  if (!data)
    return (
      <Card>
        <Empty>{t("noProfile")}</Empty>
      </Card>
    );
  return (
    <>
      <PageHeader
        title={tn("payouts")}
        description={data.program.name}
        actions={<ProgramSwitcher data={data} to="/portal/payouts" />}
      />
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
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.overview.payouts.map((payout) => (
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
      ) : (
        <Card>
          <Empty>{data.partner.status === "rejected" ? t("rejected") : t("pendingReview")}</Empty>
        </Card>
      )}
      <PayeeCard data={data} />
    </>
  );
}
