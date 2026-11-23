import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { Card, Empty, Money, nativeSelectClass, PageHeader, StatusBadge } from "~/components/kit";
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

export const Route = createFileRoute("/admin/conversions")({
  validateSearch: z.object({
    program: z.string().max(64).optional(),
    state: z.enum(STATES).optional(),
  }),
  loaderDeps: ({ search }) => ({ program: search.program, state: search.state }),
  loader: ({ deps }) => getConversionsFn({ data: deps }),
  component: ConversionsPage,
});

function ConversionsPage() {
  const t = useTranslations("conversions");
  const ts = useTranslations("states");
  const ta = useTranslations("analytics");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const { conversions, programs } = Route.useLoaderData();
  const { program, state } = Route.useLoaderDeps();
  const navigate = useNavigate({ from: Route.fullPath });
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
          </>
        }
      />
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
      </Card>
    </>
  );
}
