import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { AdminIntegrationsBack } from "~/components/admin-sub-nav";
import { PageHeader } from "~/components/kit";
import { ProviderIcon } from "~/components/provider-icon";
import { WebBillingConnect } from "~/components/web-billing-connect";
import { Button } from "~/components/ui/button";
import { DOCS } from "~/lib/docs";
import { getCreemSetupFn } from "~/server/billing/providers/creem/fns";

export const Route = createFileRoute("/admin/creem")({
  loader: () => getCreemSetupFn(),
  component: CreemPage,
});

function CreemPage() {
  const t = useTranslations("creem");
  const tw = useTranslations("webBilling");
  const { config, events, canEdit } = Route.useLoaderData();

  return (
    <>
      <AdminIntegrationsBack />
      <PageHeader
        icon={<ProviderIcon provider="creem" />}
        title={t("pageTitle")}
        description={t("pageDescription")}
        actions={
          <Button asChild variant="outline" size="sm">
            <a href={DOCS.creemGuide} target="_blank" rel="noreferrer">
              {tw("guideLink")}
            </a>
          </Button>
        }
      />
      <WebBillingConnect provider="creem" config={config} events={events} canEdit={canEdit} />
    </>
  );
}
