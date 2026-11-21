import { createFileRoute } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { Card, Empty, Money, PageHeader, StatusBadge, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDateTime } from "~/lib/format";
import {
  createPayoutBatchFn,
  getPayouts,
  markPayoutFailedFn,
  markPayoutPaidFn,
} from "~/server/fns/admin";

export const Route = createFileRoute("/admin/payouts")({
  loader: () => getPayouts(),
  component: PayoutsPage,
});

function PayoutsPage() {
  const t = useTranslations("payouts");
  const tc = useTranslations("common");
  const locale = useLocale();
  const data = Route.useLoaderData();
  const { run, pending } = useAction();

  return (
    <>
      <PageHeader title={t("title")} />
      <Card title={t("payable")} className="mb-4">
        {data.payable.length === 0 ? (
          <Empty>{t("nothingPayable")}</Empty>
        ) : (
          <div className="flex flex-wrap items-end justify-between gap-4">
            <ul className="grid gap-1 text-sm">
              {data.payable.map((row) => (
                <li key={row.currency}>
                  <Money
                    amount={row.amount}
                    currency={row.currency}
                    className="text-lg font-semibold"
                  />{" "}
                  <span className="text-muted-foreground">
                    · {row.partners} {tc("partner")}
                  </span>
                </li>
              ))}
            </ul>
            <div className="flex items-end gap-2">
              <Button
                disabled={pending}
                onClick={() => void run(() => createPayoutBatchFn(), t("createBatch"))}
              >
                {t("createBatch")}
              </Button>
            </div>
          </div>
        )}
        <p className="mt-3 text-xs text-muted-foreground">{t("confirmHint")}</p>
      </Card>

      <h2 className="mb-2 text-sm font-medium">{t("batches")}</h2>
      {data.batches.length === 0 ? (
        <Card>
          <Empty>{t("empty")}</Empty>
        </Card>
      ) : (
        <div className="grid gap-4">
          {data.batches.map((batch) => (
            <Card
              key={batch.id}
              title={formatDateTime(batch.createdAt, locale)}
              actions={
                <div className="flex items-center gap-2">
                  <StatusBadge state={batch.status} />
                  <Button size="sm" variant="outline" asChild>
                    <a href={`/api/admin/payout-batches/${batch.id}/csv`}>{t("downloadCsv")}</a>
                  </Button>
                </div>
              }
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tc("partner")}</TableHead>
                    <TableHead className="text-right">{tc("amount")}</TableHead>
                    <TableHead>{tc("status")}</TableHead>
                    <TableHead className="text-right">{tc("actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {batch.payouts.map((payout) => (
                    <TableRow key={payout.id}>
                      <TableCell>
                        {payout.partnerName}
                        <div className="text-xs text-muted-foreground">{payout.partnerEmail}</div>
                      </TableCell>
                      <TableCell className="text-right">
                        <Money amount={payout.amount} currency={payout.currency} />
                      </TableCell>
                      <TableCell>
                        <StatusBadge state={payout.status} />
                        {payout.reference ? (
                          <span className="ml-2 text-xs text-muted-foreground">
                            {payout.reference}
                          </span>
                        ) : null}
                        {payout.error ? (
                          <span className="ml-2 text-xs text-destructive">{payout.error}</span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right">
                        {payout.status === "pending" ? (
                          <div className="flex justify-end gap-1">
                            <Button
                              size="sm"
                              disabled={pending}
                              onClick={() => {
                                const reference = window.prompt(t("reference")) ?? "";
                                void run(() =>
                                  markPayoutPaidFn({
                                    data: { id: payout.id, reference: reference || null },
                                  }),
                                );
                              }}
                            >
                              {t("markPaid")}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={pending}
                              onClick={() => {
                                const error = window.prompt(t("failureReason"));
                                if (error)
                                  void run(() =>
                                    markPayoutFailedFn({ data: { id: payout.id, error } }),
                                  );
                              }}
                            >
                              {t("markFailed")}
                            </Button>
                          </div>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
