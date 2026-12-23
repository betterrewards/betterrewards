import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Empty, Money, StatusBadge, TestSaleBadge } from "~/components/kit";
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
  /** A payment in the provider's test or sandbox mode. */
  test?: boolean;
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
  const saleTitle = (entry: EntryRow) => (
    <>
      {entry.kind === "reversal"
        ? t("refunded")
        : entry.renewal
          ? t("renewalPayment")
          : t("firstPayment")}
      {entry.products?.length ? (
        <span className="text-muted-foreground"> · {entry.products.join(", ")}</span>
      ) : null}
    </>
  );
  const saleDetail = (entry: EntryRow) => (
    <>
      {entry.customerId ? maskCustomerId(entry.customerId) : ""}
      {entry.revenue != null && entry.kind === "earning" ? (
        <>
          {entry.customerId ? " · " : ""}
          {t("onRevenue")} <Money amount={entry.revenue} currency={entry.currency} />
        </>
      ) : null}
    </>
  );
  // The state, why it was voided, and when a pending one approves: one cell, so the table keeps
  // its money and actions in view.
  const status = (entry: EntryRow) => (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
      <StatusBadge state={entry.state} />
      {entry.test ? <TestSaleBadge /> : null}
      {entry.voidReason ? (
        <span className="text-xs text-muted-foreground">{entry.voidReason}</span>
      ) : null}
      {entry.state === "pending" ? (
        <span className="text-xs text-muted-foreground">
          {t("approvesOn", { date: formatDate(entry.availableAt, locale, "UTC") })}
        </span>
      ) : null}
    </div>
  );
  return (
    <>
      <div className="hidden md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{tc("created")}</TableHead>
              {props.showPartner ? <TableHead>{tc("partner")}</TableHead> : null}
              <TableHead>{t("sale")}</TableHead>
              <TableHead className="text-right">{tc("amount")}</TableHead>
              <TableHead>{tc("status")}</TableHead>
              {props.actions ? <TableHead className="text-right">{tc("actions")}</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((entry) => (
              <TableRow key={entry.id}>
                <TableCell>{formatDate(entry.createdAt, locale, timeZone)}</TableCell>
                {props.showPartner ? <TableCell>{entry.partnerName}</TableCell> : null}
                <TableCell className="min-w-48 whitespace-normal">
                  <div>{saleTitle(entry)}</div>
                  <div className="text-xs text-muted-foreground">{saleDetail(entry)}</div>
                </TableCell>
                <TableCell className="text-right">
                  <Money amount={entry.amount} currency={entry.currency} />
                </TableCell>
                <TableCell className="whitespace-normal">{status(entry)}</TableCell>
                {props.actions ? (
                  <TableCell className="text-right">{props.actions(entry)}</TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {/* Phones: one card per entry, the amount and state always in view. */}
      <ul className="m-0 grid list-none p-0 md:hidden">
        {visible.map((entry) => (
          <li
            key={entry.id}
            className="grid gap-1.5 border-b py-3 first:pt-0 last:border-0 last:pb-0"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-medium">
                  {props.showPartner ? entry.partnerName : saleTitle(entry)}
                </div>
                <div className="text-xs text-muted-foreground">
                  {formatDate(entry.createdAt, locale, timeZone)}
                </div>
              </div>
              <Money
                amount={entry.amount}
                currency={entry.currency}
                className="flex-none font-semibold"
              />
            </div>
            {props.showPartner ? <div className="text-sm">{saleTitle(entry)}</div> : null}
            <div className="text-xs text-muted-foreground">{saleDetail(entry)}</div>
            {status(entry)}
            {props.actions ? <div className="flex justify-end">{props.actions(entry)}</div> : null}
          </li>
        ))}
      </ul>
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
