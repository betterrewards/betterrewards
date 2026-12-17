import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { AdminSettingsTabs } from "~/components/admin-sub-nav";
import { Card, Empty, FilterBar, filterSelectClass, PageHeader } from "~/components/kit";
import { en } from "~/i18n/messages";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import { getAuditLogFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/audit")({
  validateSearch: z.object({ type: z.string().max(64).optional() }),
  loaderDeps: ({ search }) => ({ type: search.type }),
  loader: ({ deps }) => getAuditLogFn({ data: deps }),
  component: AuditPage,
});

type AuditEvent = Awaited<ReturnType<typeof getAuditLogFn>>["events"][number];

/** "billing_provider.platforms_updated" → "Billing provider platforms updated". */
function humanize(type: string) {
  const text = type.replace(/[._]+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The recorded data, indented, or nothing when there is none worth showing. */
function prettyData(data: string | null) {
  if (!data || data === "null" || data === "{}") return null;
  try {
    return JSON.stringify(JSON.parse(data), null, 2);
  } catch {
    return data;
  }
}

type EventPaths<T> = {
  [K in keyof T & string]: T[K] extends string ? K : `${K}.${EventPaths<T[K]>}`;
}[keyof T & string];

const hasEventPath = (type: string): type is EventPaths<typeof en.audit.events> => {
  let node: unknown = en.audit.events;
  for (const part of type.split(".")) {
    if (typeof node !== "object" || node === null || !Object.hasOwn(node, part)) return false;
    const next: unknown = Reflect.get(node, part);
    node = next;
  }
  return typeof node === "string";
};

function useEventLabel() {
  const t = useTranslations("audit");
  return (type: string) => (hasEventPath(type) ? t(`events.${type}`) : humanize(type));
}

/** What the event touched: a partner links to its page, a program to the programs list. */
function Subject({ event }: { event: AuditEvent }): ReactNode {
  if (!event.subjectType) return null;
  const name = event.subjectName;
  if (event.subjectType === "partner" && name && event.subjectId) {
    return (
      <Link
        to="/admin/partners/$id"
        params={{ id: event.subjectId }}
        className="underline underline-offset-4"
      >
        {name}
      </Link>
    );
  }
  if (event.subjectType === "program" && name) {
    return (
      <Link to="/admin/programs" className="underline underline-offset-4">
        {name}
      </Link>
    );
  }
  if (name) return <span>{name}</span>;
  if (event.subjectType === "settings") return null;
  // The label already says which kind of provider; the id is its name ("revenuecat", "paypal").
  if (
    (event.subjectType === "billing_provider" || event.subjectType === "payout_provider") &&
    event.subjectId
  ) {
    return <span className="text-muted-foreground">{event.subjectId}</span>;
  }
  // Anything else (a payout, a provider, a deleted partner) by its kind and id.
  return (
    <span className="font-mono text-xs text-muted-foreground" title={event.subjectId ?? undefined}>
      {humanize(event.subjectType)}
      {event.subjectId ? ` · ${event.subjectId}` : ""}
    </span>
  );
}

function AuditPage() {
  const t = useTranslations("audit");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const label = useEventLabel();
  const { events, types } = Route.useLoaderData();
  const { type } = Route.useLoaderDeps();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <AdminSettingsTabs />
      <FilterBar>
        <select
          aria-label={t("event")}
          className={filterSelectClass}
          value={type ?? ""}
          onChange={(e) => void navigate({ search: { type: e.target.value || undefined } })}
        >
          <option value="">{t("allEvents")}</option>
          {types.map((value) => (
            <option key={value} value={value}>
              {label(value)}
            </option>
          ))}
        </select>
      </FilterBar>
      <Card>
        {events.length === 0 ? (
          <Empty>{t("empty")}</Empty>
        ) : (
          <ul className="m-0 grid list-none divide-y p-0">
            {events.map((event) => {
              const details = prettyData(event.data);
              return (
                <li
                  key={event.id}
                  className="grid gap-x-6 gap-y-1 py-3 first:pt-0 last:pb-0 sm:grid-cols-[1fr_auto]"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                      <span className="font-medium">{label(event.type)}</span>
                      <Subject event={event} />
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {event.actorEmail ?? t("system")}
                      <span className="sm:hidden">
                        {" · "}
                        {formatDateTime(event.createdAt, locale, timeZone)}
                      </span>
                    </div>
                    {details ? (
                      <details className="mt-1 text-xs">
                        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                          {t("showDetails")}
                          <span className="ml-2 font-mono">{event.type}</span>
                        </summary>
                        <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-all">
                          {details}
                        </pre>
                      </details>
                    ) : null}
                  </div>
                  <div className="hidden text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums sm:block">
                    {formatDateTime(event.createdAt, locale, timeZone)}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}
