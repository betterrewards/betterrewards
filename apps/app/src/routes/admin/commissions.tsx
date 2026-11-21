import { createFileRoute, Link } from "@tanstack/react-router";
import { z } from "zod";
import { useTranslations } from "use-intl";
import { EntriesTable } from "~/components/entries-table";
import { Card, PageHeader, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { getEntries, voidEntryFn } from "~/server/fns/admin";

const STATES = ["pending", "approved", "paid", "void"] as const;

export const Route = createFileRoute("/admin/commissions")({
  validateSearch: z.object({ state: z.enum(STATES).optional() }),
  loaderDeps: ({ search }) => ({ state: search.state }),
  loader: ({ deps }) => getEntries({ data: { state: deps.state } }),
  component: CommissionsPage,
});

function CommissionsPage() {
  const t = useTranslations("commissions");
  const ts = useTranslations("states");
  const tp = useTranslations("partners");
  const entries = Route.useLoaderData();
  const { run, pending } = useAction();
  return (
    <>
      <PageHeader title={t("title")} />
      <div className="mb-3 flex flex-wrap gap-2 text-sm">
        <Link
          to="/admin/commissions"
          search={{}}
          className="rounded-md border px-3 py-1 data-[status=active]:bg-accent"
          activeOptions={{ includeSearch: true }}
        >
          {tp("all")}
        </Link>
        {STATES.map((state) => (
          <Link
            key={state}
            to="/admin/commissions"
            search={{ state }}
            className="rounded-md border px-3 py-1 data-[status=active]:bg-accent"
            activeOptions={{ includeSearch: true }}
          >
            {ts(state)}
          </Link>
        ))}
      </div>
      <Card>
        <EntriesTable
          entries={entries}
          showPartner
          actions={(entry) =>
            entry.state === "pending" || entry.state === "approved" ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  const reason = window.prompt(t("voidReason"));
                  if (reason && reason.trim().length >= 3) {
                    void run(() => voidEntryFn({ data: { id: entry.id, reason } }));
                  }
                }}
              >
                {t("void")}
              </Button>
            ) : null
          }
        />
      </Card>
    </>
  );
}
