import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { AdminIntegrationsBack } from "~/components/admin-sub-nav";
import { PageHeader } from "~/components/kit";
import { WebBillingConnect } from "~/components/web-billing-connect";
import { Button } from "~/components/ui/button";
import { DOCS } from "~/lib/docs";
import { getPaddleSetupFn } from "~/server/billing/providers/paddle/fns";

export const Route = createFileRoute("/admin/paddle")({
  loader: () => getPaddleSetupFn(),
  component: PaddlePage,
});

function PaddlePage() {
  const t = useTranslations("paddle");
  const tw = useTranslations("webBilling");
  const { config, events, canEdit } = Route.useLoaderData();

  return (
    <>
      <AdminIntegrationsBack />
      <PageHeader
        title={t("pageTitle")}
        description={t("pageDescription")}
        actions={
          <Button asChild variant="outline" size="sm">
            <a href={DOCS.paddleGuide} target="_blank" rel="noreferrer">
              {tw("guideLink")}
            </a>
          </Button>
        }
      />
      <WebBillingConnect provider="paddle" config={config} events={events} canEdit={canEdit} />
    </>
  );
}
