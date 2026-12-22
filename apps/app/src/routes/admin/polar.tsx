import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { AdminIntegrationsBack } from "~/components/admin-sub-nav";
import { PageHeader } from "~/components/kit";
import { ProviderIcon } from "~/components/provider-icon";
import { WebBillingConnect } from "~/components/web-billing-connect";
import { Button } from "~/components/ui/button";
import { DOCS } from "~/lib/docs";
import { getPolarSetupFn } from "~/server/billing/providers/polar/fns";

export const Route = createFileRoute("/admin/polar")({
  loader: () => getPolarSetupFn(),
  component: PolarPage,
});

function PolarPage() {
  const t = useTranslations("polar");
  const tw = useTranslations("webBilling");
  const { config, events, canEdit } = Route.useLoaderData();

  return (
    <>
      <AdminIntegrationsBack />
      <PageHeader
        icon={<ProviderIcon provider="polar" />}
        title={t("pageTitle")}
        description={t("pageDescription")}
        actions={
          <Button asChild variant="outline" size="sm">
            <a href={DOCS.polarGuide} target="_blank" rel="noreferrer">
              {tw("guideLink")}
            </a>
          </Button>
        }
      />
      <WebBillingConnect provider="polar" config={config} events={events} canEdit={canEdit} />
    </>
  );
}
