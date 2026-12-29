import { createFileRoute, Link } from "@tanstack/react-router";
import type { BillingProvider } from "../../lib/provider-ids";
import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { PageHeader } from "~/components/kit";
import {
  MobileLinksIcon,
  ProviderIcon,
  TrackingIcon,
  WebTrackingIcon,
} from "~/components/provider-icon";
import {
  APP_BILLING_PROVIDERS,
  BILLING_PROVIDER_PREFERENCE,
  type BillingProviderInfo,
  billingProviderInfo,
} from "~/lib/billing-providers";
import { cn } from "~/lib/utils";
import { type Tone, toneClassName } from "~/lib/tone";
import { getIntegrationsFn } from "~/server/fns/admin";

// Every payment provider and the tracking setup, as cards: what is in use first, then what can
// be added, grouped by where the buyer pays. Each card opens that integration's own page.

export const Route = createFileRoute("/admin/integrations")({
  loader: () => getIntegrationsFn(),
  component: IntegrationsPage,
});

type Status = { label: string; tone: Tone } | null;
type InstallTab = "web" | "mobile" | "links";

type Item = {
  key: string;
  to: BillingProviderInfo["adminPath"] | "/admin/install";
  search?: { tab?: InstallTab };
  icon: ReactNode;
  name: string;
  description: string;
  status: Status;
  action: string;
};

function IntegrationsPage() {
  const t = useTranslations("integrations");
  const { ready, connected, installDone, mobileLinks, shortLinks } = Route.useLoaderData();

  const inUse = (provider: BillingProvider) => ready[provider] || connected[provider];
  const providerItem = (provider: BillingProvider): Item => {
    const info = billingProviderInfo(provider);
    return {
      key: provider,
      to: info.adminPath,
      icon: <ProviderIcon provider={provider} className="size-8" />,
      name: info.label,
      description: t(`providers.${provider}`),
      status: ready[provider]
        ? { label: t("ready"), tone: "good" }
        : connected[provider]
          ? { label: t("unverified"), tone: "pending" }
          : null,
      action: inUse(provider) ? t("open") : t("connect"),
    };
  };
  const web = BILLING_PROVIDER_PREFERENCE.filter(
    (provider) => billingProviderInfo(provider).tracking === "web",
  );
  const app = BILLING_PROVIDER_PREFERENCE.filter((provider) =>
    APP_BILLING_PROVIDERS.includes(provider),
  );
  const webInUse = installDone || web.some(inUse);
  const appInUse = app.some(inUse);
  const mobileInUse = mobileLinks.ready || mobileLinks.started || appInUse;
  const shortLinksInUse = Boolean(shortLinks.activeSource || shortLinks.pending);

  const webTracking: Item = {
    key: "install-web",
    to: "/admin/install",
    search: { tab: "web" },
    icon: <WebTrackingIcon className="size-8" />,
    name: t("webTrackingTitle"),
    description: t("webTracking"),
    status: installDone
      ? { label: t("installed"), tone: "good" }
      : { label: t("notInstalled"), tone: "neutral" },
    action: installDone ? t("open") : t("setUp"),
  };
  const mobileTracking: Item = {
    key: "install-mobile",
    to: "/admin/install",
    search: { tab: "mobile" },
    icon: <MobileLinksIcon className="size-8" />,
    name: t("mobileTrackingTitle"),
    description: t("mobileTracking"),
    status: mobileLinks.ready
      ? { label: t("ready"), tone: "good" }
      : mobileInUse
        ? { label: t("needsSetup"), tone: "pending" }
        : { label: t("notSetUp"), tone: "neutral" },
    action: mobileLinks.ready ? t("open") : t("setUp"),
  };
  const shortLinksItem: Item = {
    key: "install-links",
    to: "/admin/install",
    search: { tab: "links" },
    icon: <TrackingIcon className="size-8" />,
    name: t("shortLinksTitle"),
    description: shortLinks.activeDomain
      ? t("shortLinksActive", { domain: shortLinks.activeDomain })
      : t("shortLinks"),
    status:
      shortLinks.activeSource && !shortLinks.pending
        ? { label: t("active"), tone: "good" }
        : shortLinks.pending
          ? { label: t("unverified"), tone: "pending" }
          : { label: t("notSetUp"), tone: "neutral" },
    action: shortLinksInUse ? t("open") : t("setUp"),
  };

  const usedProviders = BILLING_PROVIDER_PREFERENCE.filter(inUse).map(providerItem);
  const usedTracking = [
    ...(webInUse ? [webTracking] : []),
    ...(mobileInUse ? [mobileTracking] : []),
    ...(shortLinksInUse ? [shortLinksItem] : []),
  ];
  const unusedTracking = [
    ...(webInUse ? [] : [webTracking]),
    ...(mobileInUse ? [] : [mobileTracking]),
    ...(shortLinksInUse ? [] : [shortLinksItem]),
  ];
  const used = [...usedProviders, ...usedTracking];

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      {used.length > 0 ? <Group title={t("inUse")} items={used} /> : null}
      <Group
        title={t("web")}
        hint={t("webHint")}
        items={web.filter((provider) => !inUse(provider)).map(providerItem)}
      />
      <Group
        title={t("app")}
        hint={t("appHint")}
        items={app.filter((provider) => !inUse(provider)).map(providerItem)}
      />
      <Group title={t("tracking")} items={unusedTracking} />
    </>
  );
}

function Group(props: { title: string; hint?: string; items: Item[] }) {
  if (props.items.length === 0) return null;
  return (
    <section className="mb-8">
      <div className="mb-3">
        <h2 className="type-section">{props.title}</h2>
        {props.hint ? <p className="mt-0.5 text-sm text-muted-foreground">{props.hint}</p> : null}
      </div>
      <ul className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2 xl:grid-cols-3">
        {props.items.map((item) => (
          <li key={item.key}>
            <IntegrationCard item={item} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function IntegrationCard({ item }: { item: Item }) {
  return (
    <Link
      to={item.to}
      search={item.search}
      className="group flex h-full flex-col gap-3 rounded-xl border bg-card p-5 text-card-foreground transition-colors outline-none hover:border-primary/50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <div className="flex items-center gap-2">
        {item.icon}
        <span className="min-w-0 flex-1 font-semibold">{item.name}</span>
        {item.status ? (
          <span
            className={cn(
              "inline-flex flex-none items-center gap-1.5 rounded-sm px-2 py-0.5 text-xs font-medium",
              toneClassName(item.status.tone, "badge"),
            )}
          >
            <span
              className={cn("size-1.5 rounded-full", toneClassName(item.status.tone, "dot"))}
              aria-hidden
            />
            {item.status.label}
          </span>
        ) : null}
      </div>
      <p className="m-0 flex-1 text-sm text-muted-foreground">{item.description}</p>
      <span className="inline-flex items-center gap-1 text-sm font-medium text-primary">
        {item.action}
        <ArrowRight
          className="size-4 transition-transform group-hover:translate-x-0.5"
          aria-hidden
        />
      </span>
    </Link>
  );
}
