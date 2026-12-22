import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { AdminIntegrationsBack } from "~/components/admin-sub-nav";
import { PageHeader } from "~/components/kit";
import { ProviderIcon } from "~/components/provider-icon";
import { WebBillingConnect } from "~/components/web-billing-connect";
import { Button } from "~/components/ui/button";
import { DOCS } from "~/lib/docs";
import { getDodoSetupFn } from "~/server/billing/providers/dodo/fns";

export const Route = createFileRoute("/admin/dodo")({
  loader: () => getDodoSetupFn(),
  component: DodoPage,
});

function DodoPage() {
  const t = useTranslations("dodo");
  const tw = useTranslations("webBilling");
  const { config, events, canEdit } = Route.useLoaderData();

  return (
    <>
      <AdminIntegrationsBack />
      <PageHeader
        icon={<ProviderIcon provider="dodo" />}
        title={t("pageTitle")}
        description={t("pageDescription")}
        actions={
          <Button asChild variant="outline" size="sm">
            <a href={DOCS.dodoGuide} target="_blank" rel="noreferrer">
              {tw("guideLink")}
            </a>
          </Button>
        }
      />
      <WebBillingConnect provider="dodo" config={config} events={events} canEdit={canEdit} />
    </>
  );
}
