import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { AdminIntegrationsBack } from "~/components/admin-sub-nav";
import { PageHeader } from "~/components/kit";
import { ProviderIcon } from "~/components/provider-icon";
import { WebBillingConnect } from "~/components/web-billing-connect";
import { Button } from "~/components/ui/button";
import { DOCS } from "~/lib/docs";
import { getWaffoSetupFn } from "~/server/billing/providers/waffo/fns";

export const Route = createFileRoute("/admin/waffo")({
  loader: () => getWaffoSetupFn(),
  component: WaffoPage,
});

function WaffoPage() {
  const t = useTranslations("waffo");
  const tw = useTranslations("webBilling");
  const { config, events, canEdit } = Route.useLoaderData();

  return (
    <>
      <AdminIntegrationsBack />
      <PageHeader
        icon={<ProviderIcon provider="waffo" />}
        title={t("pageTitle")}
        description={t("pageDescription")}
        actions={
          <Button asChild variant="outline" size="sm">
            <a href={DOCS.waffoGuide} target="_blank" rel="noreferrer">
              {tw("guideLink")}
            </a>
          </Button>
        }
      />
      <WebBillingConnect provider="waffo" config={config} events={events} canEdit={canEdit} />
    </>
  );
}
