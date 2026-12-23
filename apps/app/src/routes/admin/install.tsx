import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { AdminIntegrationsBack } from "~/components/admin-sub-nav";
import { AppLinkSettingsPanel } from "~/components/app-link-settings";
import { InstallGuide } from "~/components/install-guide";
import { Card, PageHeader } from "~/components/kit";
import { TrackingIcon } from "~/components/provider-icon";
import { LinkSettings } from "~/components/link-settings";
import { TrackingDomainSettings } from "~/components/tracking-domain-settings";
import { getInstallFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/install")({
  loader: () => getInstallFn(),
  component: InstallPage,
});

/** Puts the tracking snippet on the owner's site and proves it works end to end. */
function InstallPage() {
  const t = useTranslations("install");
  const tl = useTranslations("linkSettings");
  const td = useTranslations("trackingDomain");
  const ta = useTranslations("appLinks");
  const data = Route.useLoaderData();
  return (
    <>
      <AdminIntegrationsBack />
      <PageHeader icon={<TrackingIcon />} title={t("title")} description={t("subtitle")} />
      <InstallGuide data={data} framed />
      <Card title={tl("title")} className="mt-4">
        <LinkSettings data={data.links} />
      </Card>
      <Card title={td("title")} className="mt-4">
        <TrackingDomainSettings data={data.trackingDomain} />
      </Card>
      <Card title={ta("title")} className="mt-4">
        <AppLinkSettingsPanel data={data.appLinks} />
      </Card>
    </>
  );
}
