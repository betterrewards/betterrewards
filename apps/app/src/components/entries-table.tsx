import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Empty, Money, StatusBadge } from "~/components/kit";
import { Button } from "~/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDate, maskCustomerId, useDisplayTimeZone } from "~/lib/format";

export type EntryRow = {
  id: string;
  kind: "earning" | "reversal";
  amount: number;
  currency: string;
  state: string;
  availableAt: Date;
  createdAt: Date;
  voidReason: string | null;
  partnerName: string;
  revenue?: number | null;
  customerId?: string | null;
  products?: string[];
  /** A later payment of an earlier customer. */
  renewal?: boolean;
};

/** Ledger entries; shared by the admin commissions page, partner detail and the portal. */
export function EntriesTable(props: {
  entries: EntryRow[];
  showPartner: boolean;
  pageSize?: number;
  actions?: (entry: EntryRow) => ReactNode;
}) {
  const t = useTranslations("commissions");
  const tc = useTranslations("common");
  const tp = useTranslations("portal");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const [page, setPage] = useState(0);
  if (props.entries.length === 0) return <Empty>{t("empty")}</Empty>;
  const pageSize = props.pageSize && props.pageSize > 0 ? props.pageSize : null;
  const pages = pageSize ? Math.max(1, Math.ceil(props.entries.length / pageSize)) : 1;
  const current = Math.min(page, pages - 1);
  const visible = pageSize
    ? props.entries.slice(current * pageSize, (current + 1) * pageSize)
    : props.entries;
  const hasPending = visible.some((entry) => entry.state === "pending");
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{tc("created")}</TableHead>
            {props.showPartner ? <TableHead>{tc("partner")}</TableHead> : null}
            <TableHead>{t("kind")}</TableHead>
            <TableHead>{t("sale")}</TableHead>
            <TableHead className="text-right">{tc("amount")}</TableHead>
            <TableHead>{tc("status")}</TableHead>
            {hasPending ? <TableHead>{t("availableAt")}</TableHead> : null}
            {props.actions ? <TableHead className="text-right">{tc("actions")}</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {visible.map((entry) => (
            <TableRow key={entry.id}>
              <TableCell>{formatDate(entry.createdAt, locale, timeZone)}</TableCell>
              {props.showPartner ? <TableCell>{entry.partnerName}</TableCell> : null}
              <TableCell>{entry.kind === "earning" ? t("earning") : t("reversal")}</TableCell>
              <TableCell>
                <div>
                  {entry.kind === "reversal"
                    ? t("refunded")
                    : entry.renewal
                      ? t("renewalPayment")
                      : t("firstPayment")}
                  {entry.products?.length ? (
                    <span className="text-muted-foreground"> · {entry.products.join(", ")}</span>
                  ) : null}
                </div>
                <div className="text-xs text-muted-foreground">
                  {entry.customerId ? maskCustomerId(entry.customerId) : ""}
                  {entry.revenue != null && entry.kind === "earning" ? (
                    <>
                      {entry.customerId ? " · " : ""}
                      {t("onRevenue")} <Money amount={entry.revenue} currency={entry.currency} />
                    </>
                  ) : null}
                </div>
              </TableCell>
              <TableCell className="text-right">
                <Money amount={entry.amount} currency={entry.currency} />
              </TableCell>
              <TableCell>
                <StatusBadge state={entry.state} />
                {entry.voidReason ? (
                  <span className="ml-2 text-xs text-muted-foreground">{entry.voidReason}</span>
                ) : null}
              </TableCell>
              {hasPending ? (
                <TableCell>
                  {entry.state === "pending" ? formatDate(entry.availableAt, locale, "UTC") : "—"}
                </TableCell>
              ) : null}
              {props.actions ? (
                <TableCell className="text-right">{props.actions(entry)}</TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {pageSize && props.entries.length > pageSize ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{tp("showingCount", { shown: visible.length, total: props.entries.length })}</span>
          <span className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={current === 0}
              onClick={() => setPage(current - 1)}
            >
              {tp("previousPage")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={current >= pages - 1}
              onClick={() => setPage(current + 1)}
            >
              {tp("nextPage")}
            </Button>
          </span>
        </div>
      ) : null}
    </>
  );
}
