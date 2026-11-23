import { formatMinorUnits } from "@betterrewards/core";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { ApplyForm } from "~/components/apply-form";
import { Button } from "~/components/ui/button";
import { formatMoney } from "~/lib/format";
import { getJoinPage } from "~/server/fns/portal";

// Public program page: who is behind it, the full terms, and the application (after signing in).
export const Route = createFileRoute("/join/$slug")({
  loader: ({ params }) => getJoinPage({ data: { slug: params.slug } }),
  head: ({ loaderData }) => {
    if (!loaderData) return {};
    const { program, company } = loaderData;
    const title = `${program.name} partner program${company.name ? ` · ${company.name}` : ""}`;
    const rate =
      program.rateType === "percent"
        ? `Earn ${(program.rateBps ?? 0) / 100}% commission`
        : `Earn ${formatMinorUnits(program.rateAmount ?? 0, program.rateCurrency ?? "usd")} ${(program.rateCurrency ?? "usd").toUpperCase()} per payment`;
    const description = (program.description ?? `${rate} as a ${program.name} partner.`).slice(
      0,
      200,
    );
    return {
      meta: [
        { title },
        { name: "robots", content: "index,follow" },
        { name: "description", content: description },
        { property: "og:type", content: "website" },
        { property: "og:title", content: title },
        { property: "og:description", content: `${rate}. ${description}`.slice(0, 200) },
        ...(company.logoUrl ? [{ property: "og:image", content: company.logoUrl }] : []),
        { name: "twitter:card", content: "summary" },
      ],
    };
  },
  component: JoinPage,
});

function Term({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 border-b py-2 text-sm last:border-b-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="m-0 text-right font-medium">{children}</dd>
    </div>
  );
}

function JoinPage() {
  const t = useTranslations("join");
  const locale = useLocale();
  const {
    program,
    company,
    viewer,
    partnerStatus,
    rejectionReason,
    payoutMinimums,
    payoutDay,
    terms,
  } = Route.useLoaderData();
  const { slug } = Route.useParams();

  const rate =
    program.rateType === "percent"
      ? t("earn", { rate: `${(program.rateBps ?? 0) / 100}%` })
      : t("earnFlat", {
          amount: formatMoney(program.rateAmount ?? 0, program.rateCurrency ?? "usd", locale),
        });
  const duration =
    program.durationKind === "first_payment"
      ? t("durationFirst")
      : program.durationKind === "fixed_months"
        ? t("durationMonths", { months: program.durationMonths ?? 0 })
        : t("durationLifetime");
  const minimums = Object.entries(payoutMinimums).filter(([, amount]) => amount > 0);

  return (
    <main className="force-light flex min-h-screen items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-xl rounded-xl border bg-card p-6">
        {company.name || company.logoUrl ? (
          <div className="mb-4 flex items-center gap-2">
            {company.logoUrl ? (
              <img
                src={company.logoUrl}
                alt=""
                referrerPolicy="no-referrer"
                className="size-9 rounded object-contain"
              />
            ) : null}
            {company.name ? <span className="font-display text-lg">{company.name}</span> : null}
          </div>
        ) : null}
        <h1 className="text-2xl">{t("title", { program: program.name })}</h1>
        <p className="mt-3 text-sm font-medium">
          {rate} {duration}
        </p>
        {program.description ? (
          <p className="mt-3 text-sm text-muted-foreground">{program.description}</p>
        ) : null}
        {company.about ? (
          <p className="mt-3 text-sm whitespace-pre-wrap text-muted-foreground">{company.about}</p>
        ) : null}
        {program.discountBps ? (
          <p className="mt-3 text-sm">
            {t("discount", { percent: `${program.discountBps / 100}%` })}
          </p>
        ) : null}
        <a
          href={company.websiteUrl ?? program.destinationUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-3 inline-flex items-center gap-1 text-sm underline underline-offset-4"
        >
          {t("visitSite")} <ExternalLink className="size-3.5" aria-hidden />
        </a>

        <h2 className="mt-6 mb-1 text-sm font-semibold">{t("termsHeading")}</h2>
        <dl className="m-0 rounded-md border px-3">
          <Term label={t("termCommission")}>
            {rate} {duration}
          </Term>
          <Term label={t("termHold")}>
            {program.holdDays > 0
              ? t("termHoldValue", { days: program.holdDays })
              : t("termHoldNone")}
          </Term>
          <Term label={t("termWindow")}>
            {t("termWindowValue", { days: program.attributionWindowDays })}
          </Term>
          <Term label={t("termMinimum")}>
            {minimums.length > 0
              ? minimums
                  .map(([currency, amount]) => formatMoney(amount, currency, locale))
                  .join(", ")
              : t("termMinimumNone")}
          </Term>
          <Term label={t("termPayout")}>
            {payoutDay ? t("termPayoutDay", { day: payoutDay }) : t("termPayoutManual")}
          </Term>
        </dl>

        <div className="mt-6">
          {partnerStatus === "approved" || partnerStatus === "suspended" ? (
            <div className="grid gap-3">
              <p className="text-sm">{t("approved")}</p>
              <Button asChild>
                <Link to="/portal" search={{ program: program.id }}>
                  {t("openPortal")}
                </Link>
              </Button>
            </div>
          ) : partnerStatus === "rejected" ? (
            <div className="rounded-md border bg-muted p-3 text-sm">
              <p>{t("rejected")}</p>
              {rejectionReason ? (
                <p className="mt-1 text-muted-foreground">
                  {t("rejectedNote", { reason: rejectionReason })}
                </p>
              ) : null}
            </div>
          ) : partnerStatus ? (
            <div className="grid gap-3">
              <p className="rounded-md border bg-muted p-3 text-sm">{t("applied")}</p>
              <Button asChild variant="outline">
                <Link to="/portal" search={{ program: program.id }}>
                  {t("openPortal")}
                </Link>
              </Button>
            </div>
          ) : !viewer ? (
            <div className="grid gap-3">
              <p className="text-sm text-muted-foreground">{t("signInFirst")}</p>
              <Button asChild>
                <Link to="/login" search={{ next: `/join/${slug}` }}>
                  {t("apply")}
                </Link>
              </Button>
            </div>
          ) : (
            <ApplyForm
              programSlug={slug}
              defaultName={viewer.name}
              submitLabel={t("apply")}
              terms={terms}
            />
          )}
        </div>
      </div>
    </main>
  );
}
