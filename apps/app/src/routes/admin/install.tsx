import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { InstallGuide } from "~/components/install-guide";
import { PageHeader } from "~/components/kit";
import { getInstallFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/install")({
  loader: () => getInstallFn(),
  component: InstallPage,
});

/** Puts the tracking snippet on the owner's site and proves it works end to end. */
function InstallPage() {
  const t = useTranslations("install");
  const data = Route.useLoaderData();
  return (
    <>
      <PageHeader title={t("title")} description={t("subtitle")} />
      <InstallGuide data={data} framed />
    </>
  );
}
