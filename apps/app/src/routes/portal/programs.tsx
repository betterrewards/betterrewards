import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { ApplyForm } from "~/components/apply-form";
import { NoMembership } from "~/components/no-membership";
import { Card, Empty, PageHeader, StatusBadge } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { formatDate, formatMoney, useDisplayTimeZone } from "~/lib/format";
import { getPortalPrograms } from "~/server/fns/portal";

export const Route = createFileRoute("/portal/programs")({
  loader: () => getPortalPrograms().catch(() => null),
  component: PortalPrograms,
});

function PortalPrograms() {
  const t = useTranslations("portalPrograms");
  const tp = useTranslations("programs");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const router = useRouter();
  const data = Route.useLoaderData();
  const [joining, setJoining] = useState<string | null>(null);
  if (!data) return <NoMembership />;
  const joined = data.programs.filter((program) => program.status !== null);
  const available = data.programs.filter((program) => program.status === null);
  const terms = (program: (typeof data.programs)[number]) => {
    const rate =
      program.rateType === "percent"
        ? `${(program.rateBps ?? 0) / 100}%`
        : formatMoney(program.rateAmount ?? 0, program.rateCurrency ?? "usd", locale);
    const duration =
      program.durationKind === "first_payment"
        ? tp("firstPayment")
        : program.durationKind === "lifetime"
          ? tp("lifetime")
          : tp("monthsCount", { months: Number(program.durationMonths) });
    return `${rate} · ${duration}`;
  };
  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <Card title={t("yours")}>
        <ul className="grid gap-2">
          {joined.map((program) => (
            <li
              key={program.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
            >
              <span>
                <span className="block font-medium">{program.name}</span>
                <span className="block text-xs text-muted-foreground">{terms(program)}</span>
                {!program.open ? (
                  <span className="block text-xs text-destructive">{t("ended")}</span>
                ) : null}
              </span>
              <span className="flex items-center gap-2">
                <StatusBadge state={program.status ?? "pending"} />
                {program.status === "rejected" && program.open ? (
                  <Button asChild size="sm">
                    <Link to="/join/$slug" params={{ slug: program.slug }}>
                      {t("reapply")}
                    </Link>
                  </Button>
                ) : null}
                <Button asChild size="sm" variant="outline">
                  <Link to="/portal" search={{ program: program.id }}>
                    {t("open")}
                  </Link>
                </Button>
              </span>
            </li>
          ))}
        </ul>
      </Card>
      <Card title={t("more")} className="mt-4">
        {available.length === 0 ? (
          <Empty>{t("none")}</Empty>
        ) : (
          <ul className="grid gap-3">
            {available.map((program) => (
              <li key={program.id} className="rounded-lg border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="font-medium">{program.name}</div>
                    <div className="text-xs text-muted-foreground">{terms(program)}</div>
                    {/* What else decides whether to apply: when money clears, what buyers get. */}
                    <ul className="m-0 mt-2 flex list-none flex-wrap gap-1.5 p-0 text-xs">
                      <li className="rounded-full border px-2 py-0.5">
                        {program.holdDays > 0
                          ? t("holdTerm", { days: program.holdDays })
                          : t("noHoldTerm")}
                      </li>
                      {program.discountBps ? (
                        <li className="rounded-full border px-2 py-0.5">
                          {t("discountTerm", { percent: program.discountBps / 100 })}
                        </li>
                      ) : null}
                    </ul>
                    {program.description ? (
                      <p className="mt-2 max-w-xl text-sm text-muted-foreground">
                        {program.description}
                      </p>
                    ) : null}
                    {program.endsAt ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {t("endsOn", { date: formatDate(program.endsAt, locale, timeZone) })}
                      </p>
                    ) : null}
                  </div>
                  {joining !== program.id ? (
                    <Button size="sm" onClick={() => setJoining(program.id)}>
                      {t("join")}
                    </Button>
                  ) : null}
                </div>
                {joining === program.id ? (
                  <div className="mt-4 max-w-md">
                    <ApplyForm
                      programSlug={program.slug}
                      defaultName={data.defaultName}
                      submitLabel={t("send")}
                      terms={data.terms}
                      hasDiscount={Boolean(program.discountBps)}
                      onApplied={() => {
                        setJoining(null);
                        void router.invalidate();
                      }}
                    />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {data.networkProgramsUrl ? (
          <a
            href={data.networkProgramsUrl}
            className="mt-4 flex items-center justify-between gap-2 rounded-xl bg-secondary px-4 py-3 text-sm font-medium hover:opacity-85"
          >
            {t("network")}
            <ArrowUpRight className="size-4 flex-none" aria-hidden />
          </a>
        ) : data.canLinkNetwork ? (
          <a
            href="/api/network/link-account"
            className="mt-4 flex items-center justify-between gap-2 rounded-xl bg-secondary px-4 py-3 text-sm font-medium hover:opacity-85"
          >
            {t("linkNetwork")}
            <ArrowUpRight className="size-4 flex-none" aria-hidden />
          </a>
        ) : null}
      </Card>
    </>
  );
}
