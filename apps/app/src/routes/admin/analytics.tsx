import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { AnalyticsFilters, AnalyticsReport } from "~/components/analytics";
import { PageHeader } from "~/components/kit";
import { getAnalyticsFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/analytics")({
  validateSearch: z.object({
    days: z.union([z.literal(7), z.literal(30), z.literal(90)]).optional(),
    program: z.string().max(64).optional(),
  }),
  loaderDeps: ({ search }) => ({ days: search.days ?? 30, program: search.program }),
  loader: ({ deps }) => getAnalyticsFn({ data: deps }),
  component: AnalyticsPage,
});

function AnalyticsPage() {
  const t = useTranslations("analytics");
  const { report, programs } = Route.useLoaderData();
  const { days, program } = Route.useLoaderDeps();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <>
      <PageHeader
        title={t("title")}
        actions={
          <AnalyticsFilters
            days={days}
            program={program}
            programs={programs}
            onChange={(search) => void navigate({ search })}
          />
        }
      />
      <AnalyticsReport report={report} showPartners />
    </>
  );
}
