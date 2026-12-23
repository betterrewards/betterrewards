import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { AdminMoneyTabs } from "~/components/admin-sub-nav";
import {
  Card,
  Empty,
  FilterBar,
  filterChipClass,
  filterSelectClass,
  Money,
  PageHeader,
  StatusBadge,
  TestSaleBadge,
} from "~/components/kit";
import { Button } from "~/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import {
  formatDate,
  formatMoney,
  formatTime,
  maskCustomerId,
  useDisplayTimeZone,
} from "~/lib/format";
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
  const tp = useTranslations("partners");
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

  type Row = (typeof conversions)[number];
  const partner = (row: Row) => (
    <>
      <Link
        to="/admin/partners/$id"
        params={{ id: row.partnerId }}
        className="font-medium hover:underline"
      >
        {row.partnerName}
      </Link>
      <div className="text-xs text-muted-foreground">{row.programName}</div>
    </>
  );
  // What was sold, then who bought it and how the sale was tied to the partner.
  const sale = (row: Row) => (
    <div>
      <ul className="m-0 grid list-none gap-0.5 p-0 text-sm">
        {row.items.map((item, index) => (
          <li
            key={`${item.name ?? "item"}-${index}`}
            className={item.eligible ? undefined : "text-muted-foreground line-through"}
            title={item.eligible ? undefined : t("notEligible")}
          >
            {item.name ?? t("unknownProduct")} · {formatMoney(item.amount, row.currency, locale)}
          </li>
        ))}
      </ul>
      <div className="text-xs text-muted-foreground">
        <span className="font-mono">{maskCustomerId(row.customerId)}</span> ·{" "}
        {t(`sources.${row.source}`)}
      </div>
    </div>
  );

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <Button asChild variant="outline" size="sm">
            <a href={csvHref}>
              <Download className="size-3.5" aria-hidden />
              {tc("exportCsv")}
            </a>
          </Button>
        }
      />
      <AdminMoneyTabs />
      <FilterBar>
        <Link
          to="/admin/conversions"
          search={{ program }}
          className={filterChipClass}
          activeOptions={{ includeSearch: true }}
        >
          {tp("all")}
        </Link>
        {STATES.map((value) => (
          <Link
            key={value}
            to="/admin/conversions"
            search={{ program, state: value }}
            className={filterChipClass}
            activeOptions={{ includeSearch: true }}
          >
            {ts(value)}
          </Link>
        ))}
        {programs.length > 1 ? (
          <select
            aria-label={ta("program")}
            className={`${filterSelectClass} ml-auto`}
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
        ) : null}
      </FilterBar>
      <Card>
        {conversions.length === 0 ? (
          <Empty>{t("empty")}</Empty>
        ) : (
          <>
            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("date")}</TableHead>
                    <TableHead>{t("partner")}</TableHead>
                    <TableHead>{t("items")}</TableHead>
                    <TableHead className="text-right">{t("revenue")}</TableHead>
                    <TableHead className="text-right">{t("commission")}</TableHead>
                    <TableHead>{t("status")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {conversions.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell>
                        {formatDate(row.createdAt, locale, timeZone)}
                        <div className="text-xs text-muted-foreground">
                          {formatTime(row.createdAt, locale, timeZone)}
                        </div>
                      </TableCell>
                      <TableCell>{partner(row)}</TableCell>
                      <TableCell className="min-w-48 whitespace-normal">{sale(row)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        <Money amount={row.revenue ?? 0} currency={row.currency} />
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <Money amount={row.commission} currency={row.currency} />
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge state={row.state} />
                          {row.test ? <TestSaleBadge /> : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {/* Phones: one card per sale, the commission and state always in view. */}
            <ul className="m-0 grid list-none p-0 md:hidden">
              {conversions.map((row) => (
                <li
                  key={row.id}
                  className="grid gap-1.5 border-b py-3 first:pt-0 last:border-0 last:pb-0"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">{partner(row)}</div>
                    <div className="flex-none text-right">
                      <Money
                        amount={row.commission}
                        currency={row.currency}
                        className="font-semibold"
                      />
                      <div className="text-xs text-muted-foreground">
                        {t("revenue")} <Money amount={row.revenue ?? 0} currency={row.currency} />
                      </div>
                    </div>
                  </div>
                  {sale(row)}
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <StatusBadge state={row.state} />
                    {row.test ? <TestSaleBadge /> : null}
                    {formatDate(row.createdAt, locale, timeZone)}{" "}
                    {formatTime(row.createdAt, locale, timeZone)}
                  </div>
                </li>
              ))}
            </ul>
          </>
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
