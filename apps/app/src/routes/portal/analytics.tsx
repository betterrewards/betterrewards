import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { AnalyticsFilters, AnalyticsReport } from "~/components/analytics";
import { Card, Empty, PageHeader } from "~/components/kit";
import { getPortalAnalytics } from "~/server/fns/portal";

export const Route = createFileRoute("/portal/analytics")({
  validateSearch: z.object({
    days: z.union([z.literal(7), z.literal(30), z.literal(90)]).optional(),
    program: z.string().max(64).optional(),
  }),
  loaderDeps: ({ search }) => ({ days: search.days ?? 30, program: search.program }),
  loader: ({ deps }) => getPortalAnalytics({ data: deps }).catch(() => null),
  component: PortalAnalytics,
});

function PortalAnalytics() {
  const t = useTranslations("analytics");
  const tp = useTranslations("portal");
  const data = Route.useLoaderData();
  const { days, program } = Route.useLoaderDeps();
  const navigate = useNavigate({ from: Route.fullPath });
  if (!data) {
    return (
      <Card>
        <Empty>{tp("noProfile")}</Empty>
      </Card>
    );
  }
  return (
    <>
      <PageHeader
        title={t("title")}
        actions={
          <AnalyticsFilters
            days={days}
            program={program}
            programs={data.programs}
            onChange={(search) => void navigate({ search })}
          />
        }
      />
      <AnalyticsReport report={data.report} showPartners={false} />
    </>
  );
}
