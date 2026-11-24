import { formatMinorUnits } from "@betterrewards/core";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { ApplyForm } from "~/components/apply-form";
import { BrandLogo } from "~/components/brand";
import { LocaleSwitcher } from "~/components/locale-switcher";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { formatMoney } from "~/lib/format";
import { getJoinPage } from "~/server/fns/portal";

const hasProgramWord = (name: string) => /\bprogram\b|计划/i.test(name);

// Public program page: who is behind it, the full terms, and the application (after signing in).
export const Route = createFileRoute("/join/$slug")({
  loader: ({ params }) => getJoinPage({ data: { slug: params.slug } }),
  head: ({ loaderData }) => {
    if (!loaderData) return {};
    const { program, company } = loaderData;
    const baseTitle = hasProgramWord(program.name)
      ? program.name
      : `${program.name} partner program`;
    const title = `${baseTitle}${company.name ? ` · ${company.name}` : ""}`;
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

function EarningsEstimator(props: {
  rateType: "percent" | "flat";
  rateBps: number | null;
  rateAmount: number | null;
  rateCurrency: string | null;
  durationKind: "first_payment" | "fixed_months" | "lifetime";
}) {
  const t = useTranslations("join");
  const locale = useLocale();
  const [customers, setCustomers] = useState(10);
  const [price, setPrice] = useState(50);
  const currency = props.rateType === "flat" ? (props.rateCurrency ?? "usd") : "usd";
  const estimatedMinor =
    props.rateType === "percent"
      ? Math.round(customers * Math.max(0, price) * 100 * ((props.rateBps ?? 0) / 10_000))
      : customers * (props.rateAmount ?? 0);

  return (
    <div className="mt-6 rounded-lg border bg-muted/40 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("estimatorTitle")}</h2>
        <div className="text-right">
          <span className="font-display text-2xl tabular-nums">
            {formatMoney(estimatedMinor, currency, locale)}
          </span>
          <span className="ml-1.5 text-xs text-muted-foreground">
            {props.durationKind === "first_payment"
              ? t("estimatorPerPayment")
              : t("estimatorPerMonth")}
          </span>
        </div>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-xs">
          <span className="flex justify-between text-muted-foreground">
            <span>{t("estimatorCustomers")}</span>
            <span className="font-medium text-foreground tabular-nums">{customers}</span>
          </span>
          <input
            type="range"
            min={1}
            max={100}
            value={customers}
            onChange={(event) => setCustomers(Number(event.target.value))}
            className="accent-primary"
          />
        </label>
        {props.rateType === "percent" ? (
          <label className="grid gap-1 text-xs">
            <span className="text-muted-foreground">{t("estimatorPrice")}</span>
            <Input
              type="number"
              min={1}
              max={100000}
              step={5}
              value={price}
              onChange={(event) => setPrice(Number(event.target.value) || 0)}
              className="h-8 bg-background text-sm tabular-nums"
            />
          </label>
        ) : null}
      </div>
    </div>
  );
}

function JoinPage() {
  const t = useTranslations("join");
  const locale = useLocale();
  const router = useRouter();
  const {
    program,
    company,
    viewer,
    partnerStatus,
    rejectionReason,
    payoutMinimums,
    payoutDay,
    autoApprove,
    terms,
  } = Route.useLoaderData();
  const { slug } = Route.useParams();
  const [reapplying, setReapplying] = useState(false);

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
        <div className="mb-4 flex items-center justify-between gap-2">
          <Link
            to="/"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            {t("allPrograms")}
          </Link>
          <LocaleSwitcher />
        </div>
        {company.name || company.logoUrl ? (
          <div className="mb-4 flex items-center gap-2">
            {company.logoUrl ? (
              <BrandLogo src={company.logoUrl} className="size-9 rounded object-contain" />
            ) : null}
            {company.name ? <span className="font-display text-lg">{company.name}</span> : null}
          </div>
        ) : null}
        <h1 className="text-2xl">
          {t(hasProgramWord(program.name) ? "titleDirect" : "title", { program: program.name })}
        </h1>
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
            {program.attributionModel === "first_click"
              ? t("termWindowFirstValue", { days: program.attributionWindowDays })
              : t("termWindowValue", { days: program.attributionWindowDays })}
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

        <EarningsEstimator
          rateType={program.rateType}
          rateBps={program.rateBps}
          rateAmount={program.rateAmount}
          rateCurrency={program.rateCurrency}
          durationKind={program.durationKind}
        />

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
            <div className="grid gap-4">
              <div className="rounded-md border bg-muted p-3 text-sm">
                <p>{t("rejected")}</p>
                {rejectionReason ? (
                  <p className="mt-1 text-muted-foreground">
                    {t("rejectedNote", { reason: rejectionReason })}
                  </p>
                ) : null}
              </div>
              {reapplying && viewer ? (
                <ApplyForm
                  programSlug={slug}
                  defaultName={viewer.name}
                  submitLabel={t("reapply")}
                  terms={terms}
                  hasDiscount={Boolean(program.discountBps)}
                  onApplied={() => {
                    setReapplying(false);
                    void router.invalidate();
                  }}
                />
              ) : (
                <Button variant="outline" onClick={() => setReapplying(true)}>
                  {t("reapply")}
                </Button>
              )}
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
              submitLabel={autoApprove ? t("apply") : t("continueApplication")}
              terms={terms}
              hasDiscount={Boolean(program.discountBps)}
              onApplied={() => {
                // Straight on: the portal sends first-time partners through the rest of
                // onboarding, keeping this program selected.
                void router.navigate({ to: "/portal", search: { program: program.id } });
              }}
            />
          )}
        </div>
      </div>
    </main>
  );
}
