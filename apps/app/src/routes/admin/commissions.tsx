import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { z } from "zod";
import { useTranslations } from "use-intl";
import { AdminMoneyTabs } from "~/components/admin-sub-nav";
import { EntriesTable } from "~/components/entries-table";
import { Card, PageHeader, PromptButton, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { approveEntryNowFn, getEntries, voidEntryFn } from "~/server/fns/admin";

const STATES = ["pending", "approved", "paid", "void"] as const;
const DEFAULT_LIMIT = 200;

export const Route = createFileRoute("/admin/commissions")({
  validateSearch: z.object({
    state: z.enum(STATES).optional(),
    limit: z.coerce.number().int().min(1).max(1000).optional(),
  }),
  loaderDeps: ({ search }) => ({ state: search.state, limit: search.limit ?? DEFAULT_LIMIT }),
  loader: ({ deps }) => getEntries({ data: deps }),
  component: CommissionsPage,
});

function CommissionsPage() {
  const t = useTranslations("commissions");
  const tc = useTranslations("common");
  const ts = useTranslations("states");
  const tp = useTranslations("partners");
  const { entries, hasMore } = Route.useLoaderData();
  const { state, limit } = Route.useLoaderDeps();
  const navigate = useNavigate({ from: Route.fullPath });
  const { run, pending } = useAction();
  const csvHref = state
    ? `/api/admin/commissions/csv?state=${encodeURIComponent(state)}`
    : "/api/admin/commissions/csv";

  return (
    <>
      <PageHeader
        title={t("title")}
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
      <div className="mb-3 flex flex-wrap gap-2 text-sm">
        <Link
          to="/admin/commissions"
          search={{}}
          className="rounded-md border px-3 py-1 data-[status=active]:bg-accent"
          activeOptions={{ includeSearch: true }}
        >
          {tp("all")}
        </Link>
        {STATES.map((value) => (
          <Link
            key={value}
            to="/admin/commissions"
            search={{ state: value }}
            className="rounded-md border px-3 py-1 data-[status=active]:bg-accent"
            activeOptions={{ includeSearch: true }}
          >
            {ts(value)}
          </Link>
        ))}
      </div>
      <Card>
        <EntriesTable
          entries={entries}
          showPartner
          actions={(entry) =>
            entry.state === "pending" || entry.state === "approved" ? (
              <div className="flex justify-end gap-1">
                {entry.state === "pending" && entry.kind === "earning" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    title={t("approveNowHint")}
                    onClick={() => {
                      if (!window.confirm(t("approveNowConfirm"))) return;
                      void run(
                        () => approveEntryNowFn({ data: { id: entry.id } }),
                        t("approvedNowToast"),
                      );
                    }}
                  >
                    {t("approveNow")}
                  </Button>
                ) : null}
                <PromptButton
                  label={t("void")}
                  title={t("voidTitle")}
                  description={t("voidHint")}
                  fieldLabel={t("voidReason")}
                  required
                  minLength={3}
                  variant="ghost"
                  disabled={pending}
                  onConfirm={(reason) =>
                    void run(() => voidEntryFn({ data: { id: entry.id, reason } }))
                  }
                />
              </div>
            ) : null
          }
        />
        {hasMore && limit < 1000 ? (
          <div className="mt-4 flex justify-center">
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                void navigate({
                  search: { state, limit: Math.min(1000, limit + DEFAULT_LIMIT) },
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
