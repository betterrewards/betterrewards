import { createFileRoute, Link } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { AdminPartnerTabs } from "~/components/admin-sub-nav";
import {
  Card,
  ConfirmButton,
  Empty,
  FilterBar,
  filterChipClass,
  PageHeader,
  PromptButton,
  useAction,
} from "~/components/kit";
import {
  RiskFlagCheck,
  RiskFlagEvidence,
  RiskStatusBadge,
  riskKindKey,
} from "~/components/risk-hints";
import { Button } from "~/components/ui/button";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import {
  dismissRiskFlagFn,
  getRiskFlagsFn,
  queueRiskSweepFn,
  suspendPartnerForRiskFlagFn,
} from "~/server/fns/admin";

export const Route = createFileRoute("/admin/partners/risk")({
  validateSearch: z.object({ view: z.enum(["open", "all"]).optional() }),
  loaderDeps: ({ search }) => ({ view: search.view ?? "open" }),
  loader: ({ deps }) => getRiskFlagsFn({ data: { view: deps.view } }),
  component: RiskPage,
});

type RiskFlag = Awaited<ReturnType<typeof getRiskFlagsFn>>["flags"][number];

function RiskFlagCard({ flag }: { flag: RiskFlag }) {
  const t = useTranslations("risk");
  const tp = useTranslations("partners");
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const { run, pending } = useAction();
  const kindKey = riskKindKey(flag.kind);
  const canSuspend = flag.partnerStatus === "approved" || flag.partnerStatus === "suspended";
  const alreadySuspended = flag.partnerStatus === "suspended";

  return (
    <Card>
      <div className="grid grid-cols-1 gap-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            to="/admin/partners/$id"
            params={{ id: flag.partnerId }}
            className="min-w-0 font-medium break-words underline-offset-4 hover:underline"
          >
            {flag.partnerName}
          </Link>
          <span className="min-w-0 text-sm break-words text-muted-foreground">
            {flag.programName}
          </span>
          <span className="ml-auto flex flex-wrap items-center gap-1.5">
            {kindKey ? (
              <span className="text-xs font-medium text-muted-foreground">{t(kindKey)}</span>
            ) : null}
            <RiskStatusBadge status={flag.status} />
          </span>
        </div>

        <RiskFlagEvidence flag={flag} />
        <RiskFlagCheck kind={flag.kind} />

        <p className="text-xs text-muted-foreground">
          {t("firstSeen")} {formatDateTime(flag.firstSeenAt, locale, timeZone)} · {t("lastSeen")}{" "}
          {formatDateTime(flag.lastSeenAt, locale, timeZone)}
        </p>

        {flag.note ? (
          <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm break-words whitespace-pre-wrap">
            {flag.note}
          </p>
        ) : null}

        {flag.status === "open" ? (
          <div className="flex flex-wrap items-center gap-2">
            <PromptButton
              label={t("dismiss")}
              title={t("dismissTitle")}
              description={t("dismissHint")}
              fieldLabel={t("noteLabel")}
              variant="outline"
              size="sm"
              loading={pending}
              onConfirm={(note) =>
                void run(
                  () => dismissRiskFlagFn({ data: { id: flag.id, note: note || null } }),
                  tc("saved"),
                )
              }
            />
            {canSuspend ? (
              <ConfirmButton
                label={alreadySuspended ? t("markConfirmed") : t("suspendPartner")}
                title={
                  alreadySuspended
                    ? t("markConfirmedTitle")
                    : tp("suspendTitle", { name: flag.partnerName })
                }
                description={
                  alreadySuspended
                    ? t("markConfirmedHint")
                    : `${tp("suspendHint")} ${t("suspendConfirmsHint")}`
                }
                confirmLabel={
                  alreadySuspended
                    ? t("markConfirmed")
                    : tp("suspendConfirm", { name: flag.partnerName })
                }
                variant={alreadySuspended ? "outline" : "danger"}
                size="sm"
                loading={pending}
                onConfirm={() =>
                  void run(() => suspendPartnerForRiskFlagFn({ data: { id: flag.id } }))
                }
              />
            ) : (
              <Button size="sm" variant="outline" asChild>
                <Link to="/admin/partners/$id" params={{ id: flag.partnerId }}>
                  {t("viewPartner")}
                </Link>
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function RiskPage() {
  const t = useTranslations("risk");
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const view = search.view ?? "open";
  const { run, pending } = useAction();

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <AdminPartnerTabs openRiskCount={data.openRiskHints} />
      <p className="mb-4 max-w-3xl text-sm text-muted-foreground">{t("intro")}</p>

      <FilterBar>
        <Link
          to="/admin/partners/risk"
          search={{ view: "open" }}
          data-status={view === "open" ? "active" : undefined}
          className={filterChipClass}
        >
          {t("openHints")} ({data.openRiskHints})
        </Link>
        <Link
          to="/admin/partners/risk"
          search={{ view: "all" }}
          data-status={view === "all" ? "active" : undefined}
          className={filterChipClass}
        >
          {t("allHints")}
        </Link>
        <span className="ml-auto">
          <Button
            variant="outline"
            loading={pending}
            onClick={() => void run(() => queueRiskSweepFn(), t("checkStarted"))}
          >
            {t("checkNow")}
          </Button>
        </span>
      </FilterBar>

      {data.flags.length === 0 ? (
        <Card>
          <Empty>{view === "open" ? t("noOpenHints") : t("noHints")}</Empty>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {data.flags.map((flag) => (
            <RiskFlagCard key={flag.id} flag={flag} />
          ))}
          {data.more ? (
            <p className="text-sm text-muted-foreground">
              {t("showingLatest", { count: data.flags.length })}
            </p>
          ) : null}
        </div>
      )}
    </>
  );
}
