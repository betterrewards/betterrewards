import { formatMinorUnits } from "@betterrewards/core";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { ArrowLeft, Check, ExternalLink, Gift, Sparkles } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { ApplyForm } from "~/components/apply-form";
import { BrandLogo } from "~/components/brand";
import { LocaleSwitcher } from "~/components/locale-switcher";
import { PoweredByFooter } from "~/components/powered-by";
import { AudienceLabels, ProductGallery } from "~/components/product-gallery";
import {
  DynamicProgramFaq,
  formatHeadlineCommission,
  formatPercent,
  InlineJoinSignIn,
  ProgramEarningsCalculator,
  type PublicProgramItem,
  usePublicFormatters,
} from "~/components/public-program";
import { RichText } from "~/components/rich-text";
import { Button } from "~/components/ui/button";
import { formatMoney } from "~/lib/format";
import { getJoinPage } from "~/server/fns/portal";

const hasProgramWord = (name: string) => /\bprogram\b|计划/i.test(name);

// Public program page: who is behind it, full terms, calculator, FAQ, and inline application.
export const Route = createFileRoute("/join/$slug")({
  loader: ({ params }) => getJoinPage({ data: { slug: params.slug } }),
  head: ({ loaderData }) => {
    if (!loaderData) return {};
    const { program, company, images } = loaderData;
    // The cover is made to be looked at; a logo on its own suits only a small card.
    const cover = images[0];
    const picture = cover?.url ?? company.logoUrl;
    const baseTitle = hasProgramWord(program.name)
      ? program.name
      : `${program.name} partner program`;
    const title = `${baseTitle}${company.name ? ` · ${company.name}` : ""}`;
    const rate =
      program.rateType === "percent"
        ? `Earn ${(program.rateBps ?? 0) / 100}% commission`
        : `Earn ${formatMinorUnits(program.rateAmount ?? 0, program.rateCurrency ?? "usd")} ${(program.rateCurrency ?? "usd").toUpperCase()} per payment`;
    const summary = program.description?.trim() || company.tagline?.trim() || null;
    const description = (
      summary ? `${rate}. ${summary}` : `${rate} as a ${program.name} partner.`
    ).slice(0, 200);
    return {
      meta: [
        { title },
        // An invite-only program's page is for whoever has the link, not for search results.
        { name: "robots", content: program.listed ? "index,follow" : "noindex,nofollow" },
        { name: "description", content: description },
        { property: "og:type", content: "website" },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        ...(picture
          ? [
              { property: "og:image", content: picture },
              ...(cover
                ? [
                    { property: "og:image:width", content: String(cover.width) },
                    { property: "og:image:height", content: String(cover.height) },
                  ]
                : []),
              { name: "twitter:image", content: picture },
            ]
          : []),
        { name: "twitter:card", content: cover ? "summary_large_image" : "summary" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
      ],
    };
  },
  component: JoinPage,
});

function Term({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 border-b py-2.5 text-sm last:border-b-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="m-0 text-right font-medium">{children}</dd>
    </div>
  );
}

function JoinPage() {
  const t = useTranslations("join");
  const tl = useTranslations("landing");
  const tp = useTranslations("publicPages");
  const locale = useLocale();
  const router = useRouter();
  const { durationText, durationShort, formatPlatforms, formatPayoutMethods, formatMinimums } =
    usePublicFormatters();
  const {
    program,
    company,
    viewer,
    partnerStatus,
    rejectionReason,
    payoutMinimums,
    payoutDay,
    autoApprove,
    payoutMethods,
    platforms,
    defaultEstimatePrice,
    googleEnabled,
    onlyOidc,
    terms,
    portalHost,
    images,
  } = Route.useLoaderData();
  const { slug } = Route.useParams();
  const [reapplying, setReapplying] = useState(false);

  const programSummary: PublicProgramItem = {
    id: program.id,
    slug: program.slug,
    name: program.name,
    description: program.description,
    destinationUrl: program.destinationUrl,
    rateType: program.rateType,
    rateBps: program.rateBps,
    rateAmount: program.rateAmount,
    rateCurrency: program.rateCurrency,
    durationKind: program.durationKind,
    durationMonths: program.durationMonths,
    holdDays: program.holdDays,
    attributionWindowDays: program.attributionWindowDays,
    attributionModel: program.attributionModel,
    discountBps: program.discountBps,
    defaultEstimatePrice,
  };

  const headline = formatHeadlineCommission(programSummary, locale);
  const durationClause = durationText(program.durationKind, program.durationMonths);
  const commissionSentence =
    program.durationKind === "first_payment"
      ? program.rateType === "percent"
        ? t("earnFirst", { rate: formatPercent(program.rateBps ?? 0) })
        : t("earnFlatFirst", {
            amount: formatMoney(program.rateAmount ?? 0, program.rateCurrency ?? "usd", locale),
          })
      : `${
          program.rateType === "percent"
            ? t("earn", { rate: formatPercent(program.rateBps ?? 0) })
            : t("earnFlat", {
                amount: formatMoney(program.rateAmount ?? 0, program.rateCurrency ?? "usd", locale),
              })
        }${durationClause.startsWith("（") ? "" : " "}${durationClause}`;
  const isStaffPreview = viewer?.role === "owner" || viewer?.role === "admin";
  const minimumsText = formatMinimums(payoutMinimums);
  const methodsText = formatPayoutMethods(payoutMethods);
  const platformsText = platforms.length > 0 ? formatPlatforms(platforms) : null;

  const elsewhere =
    portalHost && viewer ? (
      <p className="text-xs text-muted-foreground">
        {t("portalElsewhere", { host: portalHost, email: viewer.email })}
      </p>
    ) : null;

  return (
    <main className="force-light flex min-h-screen flex-col bg-background text-foreground">
      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-8 sm:px-6 sm:py-10">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b pb-5">
          <div className="flex flex-wrap items-center gap-4">
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="size-3.5" aria-hidden />
              {t("allPrograms")}
            </Link>
            {company.name || company.logoUrl ? (
              <div className="flex items-center gap-2 border-l pl-4">
                {company.logoUrl ? (
                  <BrandLogo src={company.logoUrl} className="size-7 rounded object-contain" />
                ) : null}
                {company.name ? <span className="type-section">{company.name}</span> : null}
              </div>
            ) : null}
          </div>
          <div className="flex items-center gap-3">
            <a
              href={company.websiteUrl ?? program.destinationUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
              {t("visitSite")}
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
            <LocaleSwitcher />
          </div>
        </header>

        <div className="grid flex-1 items-start gap-6 pt-8 pb-14 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.88fr)] lg:gap-8">
          <section className="min-w-0 rounded-xl border bg-card p-6 lg:col-start-1">
            <div className="flex flex-wrap items-center gap-2">
              {autoApprove ? (
                <span className="inline-flex items-center gap-1.5 rounded-sm bg-success-soft px-2.5 py-0.5 text-xs font-semibold text-success-foreground">
                  <Sparkles className="size-3" aria-hidden />
                  {tl("instantBadge")}
                </span>
              ) : null}
              {platformsText ? (
                <span className="rounded-sm border bg-background px-2.5 py-0.5 font-mono text-xs text-muted-foreground">
                  {platformsText}
                </span>
              ) : null}
            </div>

            <h1 className="mt-3 type-heading text-foreground">
              {t(hasProgramWord(program.name) ? "titleDirect" : "title", {
                program: program.name,
              })}
            </h1>

            <div className="mt-5 flex flex-wrap items-center gap-3 rounded-xl border bg-background/70 px-4 py-3.5">
              <span className="type-heading leading-none text-foreground">{headline}</span>
              <div className="min-w-0">
                <p className="text-sm font-semibold">
                  {durationShort(program.durationKind, program.durationMonths)}
                </p>
                <p className="text-xs text-muted-foreground">{commissionSentence}</p>
              </div>
            </div>

            {program.discountBps ? (
              <div className="mt-4 inline-flex items-center gap-2 rounded-xl border bg-secondary px-3 py-1.5 text-xs font-semibold text-foreground">
                <Gift className="size-3.5" aria-hidden />
                {t("discount", { percent: formatPercent(program.discountBps) })}
              </div>
            ) : null}

            {program.description ? (
              <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
                {program.description}
              </p>
            ) : null}
            {company.tagline || company.about || images.length > 0 ? (
              <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-4 border-t pt-5">
                {company.tagline ? (
                  <p className="type-section text-foreground">{company.tagline}</p>
                ) : null}
                <ProductGallery images={images} label={company.name || program.name} />
                {company.about ? (
                  <RichText source={company.about} className="text-muted-foreground" />
                ) : null}
                <AudienceLabels labels={company.audiences} />
              </div>
            ) : null}
          </section>

          <aside
            id="apply"
            className="min-w-0 scroll-mt-6 lg:col-start-2 lg:row-start-1 lg:row-end-[-1] lg:self-start lg:sticky lg:top-6"
          >
            <div className="rounded-xl border bg-card p-6">
              <h2 className="type-section text-foreground">{tp("joinCardHeading")}</h2>
              <p className="mt-1.5 text-sm text-muted-foreground">
                {autoApprove ? tp("joinCardSubtitleInstant") : tp("joinCardSubtitleReview")}
              </p>

              <ul className="mt-4 grid gap-2 border-y py-3.5 text-xs text-muted-foreground">
                <li className="flex items-center gap-2">
                  <Check className="size-3.5 flex-none text-success" aria-hidden />
                  <span>{tp("joinTrustFree")}</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="size-3.5 flex-none text-success" aria-hidden />
                  <span>{tp("joinTrustCode")}</span>
                </li>
                <li className="flex items-center gap-2">
                  <Check className="size-3.5 flex-none text-success" aria-hidden />
                  <span>{tp("joinTrustPayouts", { methods: methodsText })}</span>
                </li>
              </ul>

              <div className="mt-5">
                {partnerStatus === "approved" || partnerStatus === "suspended" ? (
                  <div className="grid gap-3">
                    <p className="text-sm">{t("approved")}</p>
                    {elsewhere}
                    <Button asChild className="rounded-lg">
                      <Link to="/portal" search={{ program: program.id }}>
                        {t("openPortal")}
                      </Link>
                    </Button>
                  </div>
                ) : partnerStatus === "rejected" ? (
                  <div className="grid gap-4">
                    <div className="rounded-xl border bg-muted p-3 text-sm">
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
                        collectProfile
                        requireChannel={!autoApprove}
                        submitLabel={t("reapply")}
                        terms={terms}
                        hasDiscount={Boolean(program.discountBps)}
                        onApplied={() => {
                          setReapplying(false);
                          void router.invalidate();
                        }}
                      />
                    ) : (
                      <Button
                        variant="outline"
                        className="rounded-lg"
                        onClick={() => setReapplying(true)}
                      >
                        {t("reapply")}
                      </Button>
                    )}
                  </div>
                ) : partnerStatus ? (
                  <div className="grid gap-3">
                    <div
                      role="status"
                      className="grid gap-1 rounded-xl border bg-muted p-3 text-sm"
                    >
                      <p>{t("applied")}</p>
                      {viewer ? (
                        <p className="text-muted-foreground">
                          {t("appliedNext", {
                            company: company.name || program.name,
                            email: viewer.email,
                          })}
                        </p>
                      ) : null}
                    </div>
                    {elsewhere}
                    <Button asChild variant="outline" className="rounded-lg">
                      <Link to="/portal" search={{ program: program.id }}>
                        {t("openPortal")}
                      </Link>
                    </Button>
                  </div>
                ) : isStaffPreview && viewer ? (
                  <div className="grid gap-4">
                    <div className="rounded-xl border bg-secondary/70 p-3.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-foreground">
                          {t("staffPreviewTitle")}
                        </span>
                        <Link
                          to="/admin/programs"
                          className="font-semibold underline underline-offset-4"
                        >
                          {t("staffPreviewBack")}
                        </Link>
                      </div>
                      <p className="mt-1 text-muted-foreground">
                        {t("staffPreviewBody", { email: viewer.email })}
                      </p>
                    </div>
                    <InlineJoinSignIn
                      callbackURL={`/join/${slug}#apply`}
                      googleEnabled={googleEnabled}
                      onlyOidc={onlyOidc}
                      autoApprove={autoApprove}
                      previewOnly
                    />
                  </div>
                ) : !viewer ? (
                  <InlineJoinSignIn
                    callbackURL={`/join/${slug}#apply`}
                    googleEnabled={googleEnabled}
                    onlyOidc={onlyOidc}
                    autoApprove={autoApprove}
                  />
                ) : (
                  <ApplyForm
                    programSlug={slug}
                    defaultName={viewer.name}
                    collectProfile
                    requireChannel={!autoApprove}
                    submitLabel={autoApprove ? t("apply") : t("continueApplication")}
                    terms={terms}
                    hasDiscount={Boolean(program.discountBps)}
                    onApplied={() => {
                      // Straight on: the portal sends first-time partners through the rest of
                      // onboarding, keeping this program selected.
                      // With the partner console elsewhere there is nothing more to fill in: stay
                      // and say the application is in.
                      void (portalHost
                        ? router.invalidate()
                        : router.navigate({ to: "/portal", search: { program: program.id } }));
                    }}
                  />
                )}
              </div>
            </div>
          </aside>

          <div className="min-w-0 lg:col-start-1">
            <ProgramEarningsCalculator programs={[programSummary]} compact />
          </div>

          <section className="min-w-0 rounded-xl border bg-card p-6 lg:col-start-1">
            <h2 className="mb-2 text-sm font-semibold text-muted-foreground">
              {t("termsHeading")}
            </h2>
            <dl className="m-0">
              <Term label={t("termCommission")}>{commissionSentence}</Term>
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
              <Term label={t("termMinimum")}>{minimumsText ?? t("termMinimumNone")}</Term>
              <Term label={t("termPayout")}>
                {payoutDay ? t("termPayoutDay", { day: payoutDay }) : t("termPayoutManual")}
              </Term>
              <Term label={t("termPayoutMethods")}>{methodsText}</Term>
              {platformsText ? <Term label={t("termPlatforms")}>{platformsText}</Term> : null}
            </dl>
          </section>

          <div className="min-w-0 lg:col-start-1">
            <DynamicProgramFaq
              programs={[programSummary]}
              autoApprove={autoApprove}
              payoutDay={payoutDay}
              payoutMinimums={payoutMinimums}
              payoutMethods={payoutMethods}
              platforms={platforms}
            />
          </div>
        </div>

        <PoweredByFooter className="mt-auto justify-start border-t pt-6" />
      </div>
    </main>
  );
}
