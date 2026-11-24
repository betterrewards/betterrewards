import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { AdminMoneyTabs } from "~/components/admin-sub-nav";
import { Card, Empty, Money, nativeSelectClass, PageHeader, StatusBadge } from "~/components/kit";
import { Button } from "~/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDateTime, formatMoney, maskCustomerId, useDisplayTimeZone } from "~/lib/format";
import { getConversionsFn } from "~/server/fns/admin";

const STATES = ["pending", "approved", "paid", "void"] as const;
const DEFAULT_LIMIT = 200;

export const Route = createFileRoute("/admin/conversions")({
  validateSearch: z.object({
    program: z.string().max(64).optional(),
    state: z.enum(STATES).optional(),
    limit: z.coerce.number().int().min(1).max(1000).optional(),
  }),
  loaderDeps: ({ search }) => ({
    program: search.program,
    state: search.state,
    limit: search.limit ?? DEFAULT_LIMIT,
  }),
  loader: ({ deps }) => getConversionsFn({ data: deps }),
  component: ConversionsPage,
});

function ConversionsPage() {
  const t = useTranslations("conversions");
  const tc = useTranslations("common");
  const ts = useTranslations("states");
  const ta = useTranslations("analytics");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const { conversions, hasMore, programs } = Route.useLoaderData();
  const { program, state, limit } = Route.useLoaderDeps();
  const navigate = useNavigate({ from: Route.fullPath });
  const csvParams = new URLSearchParams();
  if (program) csvParams.set("program", program);
  if (state) csvParams.set("state", state);
  const csvHref = csvParams.size
    ? `/api/admin/conversions/csv?${csvParams.toString()}`
    : "/api/admin/conversions/csv";

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            <select
              aria-label={ta("program")}
              className={nativeSelectClass}
              value={program ?? ""}
              onChange={(e) =>
                void navigate({ search: { program: e.target.value || undefined, state } })
              }
            >
              <option value="">{ta("allPrograms")}</option>
              {programs.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
            <select
              aria-label={t("status")}
              className={nativeSelectClass}
              value={state ?? ""}
              onChange={(e) => {
                const next = STATES.find((value) => value === e.target.value);
                void navigate({ search: { program, state: next } });
              }}
            >
              <option value="">{t("allStatuses")}</option>
              {STATES.map((value) => (
                <option key={value} value={value}>
                  {ts(value)}
                </option>
              ))}
            </select>
            <Button asChild variant="outline" size="sm">
              <a href={csvHref}>
                <Download className="size-3.5" aria-hidden />
                {tc("exportCsv")}
              </a>
            </Button>
          </>
        }
      />
      <AdminMoneyTabs />
      <Card>
        {conversions.length === 0 ? (
          <Empty>{t("empty")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("date")}</TableHead>
                <TableHead>{t("partner")}</TableHead>
                <TableHead>{t("customer")}</TableHead>
                <TableHead>{t("items")}</TableHead>
                <TableHead className="text-right">{t("revenue")}</TableHead>
                <TableHead className="text-right">{t("commission")}</TableHead>
                <TableHead>{t("status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {conversions.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="whitespace-nowrap">
                    {formatDateTime(row.createdAt, locale, timeZone)}
                  </TableCell>
                  <TableCell>
                    <Link
                      to="/admin/partners/$id"
                      params={{ id: row.partnerId }}
                      className="font-medium hover:underline"
                    >
                      {row.partnerName}
                    </Link>
                    <div className="text-xs text-muted-foreground">{row.programName}</div>
                  </TableCell>
                  <TableCell>
                    <span className="font-mono text-xs">{maskCustomerId(row.customerId)}</span>
                    <div className="text-xs text-muted-foreground">
                      {t(`sources.${row.source}`)}
                    </div>
                  </TableCell>
                  <TableCell>
                    <ul className="grid gap-0.5 text-xs">
                      {row.items.map((item, index) => (
                        <li
                          key={`${item.name ?? "item"}-${index}`}
                          className={
                            item.eligible ? undefined : "text-muted-foreground line-through"
                          }
                          title={item.eligible ? undefined : t("notEligible")}
                        >
                          {item.name ?? t("unknownProduct")} ·{" "}
                          {formatMoney(item.amount, row.currency, locale)}
                        </li>
                      ))}
                    </ul>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    <Money amount={row.revenue ?? 0} currency={row.currency} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    <Money amount={row.commission} currency={row.currency} />
                  </TableCell>
                  <TableCell>
                    <StatusBadge state={row.state} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {hasMore && limit < 1000 ? (
          <div className="mt-4 flex justify-center">
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                void navigate({
                  search: { program, state, limit: Math.min(1000, limit + DEFAULT_LIMIT) },
                })
              }
            >
              {tc("loadMore")}
            </Button>
          </div>
        ) : null}
      </Card>
    </>
  );
}
