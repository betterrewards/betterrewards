import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { AdminSettingsTabs } from "~/components/admin-sub-nav";
import { Card, Empty, nativeSelectClass, PageHeader } from "~/components/kit";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import { getAuditLogFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/audit")({
  validateSearch: z.object({ type: z.string().max(64).optional() }),
  loaderDeps: ({ search }) => ({ type: search.type }),
  loader: ({ deps }) => getAuditLogFn({ data: deps }),
  component: AuditPage,
});

function AuditPage() {
  const t = useTranslations("audit");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const { events, types } = Route.useLoaderData();
  const { type } = Route.useLoaderDeps();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <select
            aria-label={t("event")}
            className={nativeSelectClass}
            value={type ?? ""}
            onChange={(e) => void navigate({ search: { type: e.target.value || undefined } })}
          >
            <option value="">{t("allEvents")}</option>
            {types.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        }
      />
      <AdminSettingsTabs />
      <Card>
        {events.length === 0 ? (
          <Empty>{t("empty")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("when")}</TableHead>
                <TableHead>{t("event")}</TableHead>
                <TableHead>{t("actor")}</TableHead>
                <TableHead>{t("subject")}</TableHead>
                <TableHead>{t("details")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((event) => (
                <TableRow key={event.id}>
                  <TableCell className="whitespace-nowrap">
                    {formatDateTime(event.createdAt, locale, timeZone)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{event.type}</TableCell>
                  <TableCell className="text-xs">{event.actorEmail ?? t("system")}</TableCell>
                  <TableCell className="font-mono text-xs">
                    {event.subjectType ? `${event.subjectType}:${event.subjectId ?? ""}` : "—"}
                  </TableCell>
                  <TableCell
                    className="max-w-xs truncate font-mono text-xs"
                    title={event.data ?? ""}
                  >
                    {event.data ?? "—"}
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
