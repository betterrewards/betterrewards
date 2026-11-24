import { useLocale, useTranslations } from "use-intl";
import { Empty, Money, StatusBadge } from "~/components/kit";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDate, maskCustomerId, useDisplayTimeZone } from "~/lib/format";
import type { ReactNode } from "react";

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
};

/** Ledger entries; shared by the admin commissions page, partner detail and the portal. */
export function EntriesTable(props: {
  entries: EntryRow[];
  showPartner: boolean;
  actions?: (entry: EntryRow) => ReactNode;
}) {
  const t = useTranslations("commissions");
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  if (props.entries.length === 0) return <Empty>{t("empty")}</Empty>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{tc("created")}</TableHead>
          {props.showPartner ? <TableHead>{tc("partner")}</TableHead> : null}
          <TableHead>{t("kind")}</TableHead>
          <TableHead>{t("sale")}</TableHead>
          <TableHead className="text-right">{tc("amount")}</TableHead>
          <TableHead>{tc("status")}</TableHead>
          <TableHead>{t("availableAt")}</TableHead>
          {props.actions ? <TableHead className="text-right">{tc("actions")}</TableHead> : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {props.entries.map((entry) => (
          <TableRow key={entry.id}>
            <TableCell>{formatDate(entry.createdAt, locale, timeZone)}</TableCell>
            {props.showPartner ? <TableCell>{entry.partnerName}</TableCell> : null}
            <TableCell>{entry.kind === "earning" ? t("earning") : t("reversal")}</TableCell>
            <TableCell>
              <div>{entry.products?.join(", ") || t("payment")}</div>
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
            <TableCell>
              {entry.state === "pending" ? formatDate(entry.availableAt, locale, timeZone) : "—"}
            </TableCell>
            {props.actions ? (
              <TableCell className="text-right">{props.actions(entry)}</TableCell>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
