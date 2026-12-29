import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { AdminIntegrationsBack, subNavClass, subNavItemClass } from "~/components/admin-sub-nav";
import { AppLinkSettingsPanel } from "~/components/app-link-settings";
import { InstallGuide } from "~/components/install-guide";
import { Card, PageHeader } from "~/components/kit";
import { TrackingIcon } from "~/components/provider-icon";
import { LinkSettings } from "~/components/link-settings";
import { TrackingDomainSettings } from "~/components/tracking-domain-settings";
import { parseShortLinkTemplate, partnerShortLink, partnerViaLink } from "~/lib/links";
import { type Tone, toneClassName } from "~/lib/tone";
import { cn } from "~/lib/utils";
import { getInstallFn } from "~/server/fns/admin";

const INSTALL_TABS = ["web", "mobile", "links"] as const;
type InstallTab = (typeof INSTALL_TABS)[number];

export const Route = createFileRoute("/admin/install")({
  validateSearch: z.object({
    tab: z.enum(INSTALL_TABS).optional(),
  }),
  loader: () => getInstallFn(),
  component: InstallPage,
});

function TabDot({ tone }: { tone: Tone }) {
  return (
    <span
      className={cn("ml-1.5 inline-block size-1.5 rounded-full", toneClassName(tone, "dot"))}
      aria-hidden
    />
  );
}

/** Puts tracking in place across web, mobile app links, and short links. */
function InstallPage() {
  const t = useTranslations("install");
  const tl = useTranslations("linkSettings");
  const td = useTranslations("trackingDomain");
  const ta = useTranslations("appLinks");
  const data = Route.useLoaderData();
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  const activeTab: InstallTab = tab ?? "web";

  const liveDomain = data.liveTrackingDomain;
  const customTemplate = data.links.shortLinkTemplate
    ? parseShortLinkTemplate(data.links.shortLinkTemplate)
    : null;
  const fallbackBase = data.landingUrl ?? data.links.websiteUrl ?? "https://example.com";
  const activeLink =
    partnerShortLink(
      { trackingDomain: liveDomain, template: data.links.shortLinkTemplate },
      "alice",
    ) ??
    (() => {
      try {
        return partnerViaLink(fallbackBase, "alice");
      } catch {
        return "https://example.com?via=alice";
      }
    })();
  const activeSource = liveDomain ? "domain" : customTemplate ? "custom" : "default";

  const webTone: Tone = data.installDone ? "good" : "neutral";
  const mobileTone: Tone = data.mobileLinksReady
    ? "good"
    : data.hasAppBilling || Boolean(data.trackingDomain.domain)
      ? "pending"
      : "neutral";
  const linksTone: Tone = liveDomain
    ? "good"
    : customTemplate
      ? data.links.shortLinkVerifiedAt
        ? "good"
        : "pending"
      : data.trackingDomain.domain
        ? "pending"
        : "neutral";

  const openTab = (next: InstallTab) => {
    void navigate({ search: { tab: next }, replace: true });
  };

  return (
    <>
      <AdminIntegrationsBack />
      <PageHeader icon={<TrackingIcon />} title={t("title")} description={t("subtitle")} />

      <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-4 py-3 text-sm">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="text-xs font-medium text-muted-foreground">{t("activeLinkLabel")}</span>
          <code className="truncate font-mono text-xs font-medium text-foreground">
            {activeLink}
          </code>
        </div>
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-sm px-2 py-0.5 text-xs font-medium",
            toneClassName(activeSource === "default" ? "neutral" : "good", "badge"),
          )}
        >
          <span
            className={cn(
              "size-1.5 rounded-full",
              toneClassName(activeSource === "default" ? "neutral" : "good", "dot"),
            )}
            aria-hidden
          />
          {t(`activeLinkSource.${activeSource}`)}
        </span>
      </div>

      <div role="tablist" aria-label={t("tabsLabel")} className={subNavClass}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "web"}
          data-status={activeTab === "web" ? "active" : undefined}
          onClick={() => openTab("web")}
          className={subNavItemClass}
        >
          {t("tabs.web")}
          <TabDot tone={webTone} />
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "mobile"}
          data-status={activeTab === "mobile" ? "active" : undefined}
          onClick={() => openTab("mobile")}
          className={subNavItemClass}
        >
          {t("tabs.mobile")}
          <TabDot tone={mobileTone} />
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "links"}
          data-status={activeTab === "links" ? "active" : undefined}
          onClick={() => openTab("links")}
          className={subNavItemClass}
        >
          {t("tabs.links")}
          <TabDot tone={linksTone} />
        </button>
      </div>

      {activeTab === "web" ? (
        <>
          <InstallGuide data={data} framed />
          <Card title={tl("webTitle")} className="mt-4">
            <LinkSettings data={data.links} section="web" />
          </Card>
        </>
      ) : null}

      {activeTab === "mobile" ? (
        <Card title={ta("title")}>
          <AppLinkSettingsPanel data={data.appLinks} onOpenShortLinks={() => openTab("links")} />
        </Card>
      ) : null}

      {activeTab === "links" ? (
        <div className="grid gap-4">
          <Card title={td("title")}>
            <TrackingDomainSettings data={data.trackingDomain} />
          </Card>
          <Card title={tl("shortTitle")}>
            <LinkSettings data={data.links} section="short" overriddenBy={liveDomain} />
          </Card>
        </div>
      ) : null}
    </>
  );
}
