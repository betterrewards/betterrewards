import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { EntriesTable } from "~/components/entries-table";
import { Card, Empty, PageHeader } from "~/components/kit";
import { ProgramSwitcher } from "~/components/portal";
import { getPortal } from "~/server/fns/portal";

export const Route = createFileRoute("/portal/commissions")({
  validateSearch: z.object({ program: z.string().max(64).optional() }),
  loaderDeps: ({ search }) => ({ program: search.program }),
  loader: ({ deps }) => getPortal({ data: deps }).catch(() => null),
  component: PortalCommissions,
});

/** Every commission and reversal, newest first. */
function PortalCommissions() {
  const t = useTranslations("portal");
  const tn = useTranslations("nav");
  const data = Route.useLoaderData();

  if (!data)
    return (
      <Card>
        <Empty>{t("noProfile")}</Empty>
      </Card>
    );
  return (
    <>
      <PageHeader
        title={tn("commissions")}
        description={data.program.name}
        actions={<ProgramSwitcher data={data} to="/portal/commissions" />}
      />
      {!data.overview ? (
        <Card>
          <Empty>{data.partner.status === "rejected" ? t("rejected") : t("pendingReview")}</Empty>
        </Card>
      ) : (
        <Card>
          <EntriesTable entries={data.entries} showPartner={false} />
        </Card>
      )}
    </>
  );
}
