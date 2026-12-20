import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { z } from "zod";
import { useTranslations } from "use-intl";
import { AdminMoneyTabs } from "~/components/admin-sub-nav";
import { EntriesTable } from "~/components/entries-table";
import {
  Card,
  ConfirmButton,
  FilterBar,
  filterChipClass,
  PageHeader,
  PromptButton,
  useAction,
} from "~/components/kit";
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
      <FilterBar>
        <Link
          to="/admin/commissions"
          search={{}}
          className={filterChipClass}
          activeOptions={{ includeSearch: true }}
        >
          {tp("all")}
        </Link>
        {STATES.map((value) => (
          <Link
            key={value}
            to="/admin/commissions"
            search={{ state: value }}
            className={filterChipClass}
            activeOptions={{ includeSearch: true }}
          >
            {ts(value)}
          </Link>
        ))}
      </FilterBar>
      <Card>
        <EntriesTable
          entries={entries}
          showPartner
          actions={(entry) =>
            entry.state === "pending" || entry.state === "approved" ? (
              <div className="flex justify-end gap-1">
                {entry.state === "pending" && entry.kind === "earning" ? (
                  <ConfirmButton
                    label={t("approveNow")}
                    title={t("approveNowTitle")}
                    description={t("approveNowConfirm")}
                    confirmLabel={t("approveNowButton")}
                    hint={t("approveNowHint")}
                    variant="outline"
                    loading={pending}
                    onConfirm={() =>
                      void run(
                        () => approveEntryNowFn({ data: { id: entry.id } }),
                        t("approvedNowToast"),
                      )
                    }
                  />
                ) : null}
                <PromptButton
                  label={t("void")}
                  title={t("voidTitle")}
                  description={t("voidHint")}
                  confirmLabel={t("voidTitle")}
                  fieldLabel={t("voidReason")}
                  required
                  minLength={3}
                  variant="danger"
                  loading={pending}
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
