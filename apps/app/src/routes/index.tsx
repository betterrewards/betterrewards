import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { ArrowRight, Calculator, ExternalLink, Gift, Sparkles } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { BrandLogo, BrandMark } from "~/components/brand";
import { LocaleSwitcher } from "~/components/locale-switcher";
import { PoweredByFooter } from "~/components/powered-by";
import {
  DynamicProgramFaq,
  formatHeadlineCommission,
  formatPercent,
  HowItWorksSection,
  PartnerPerksGrid,
  ProgramEarningsCalculator,
  type PublicProgramItem,
  sampleReferralLink,
  usePublicFormatters,
} from "~/components/public-program";
import { Button } from "~/components/ui/button";
import { getPublicDirectoryFn } from "~/server/fns/portal";
import { getViewer } from "~/server/fns/session";

// Sends signed-in users to their home; renders the public branded program directory for visitors
// when at least one open program exists (falling back to /login on a fresh instance).
export const Route = createFileRoute("/")({
  beforeLoad: async () => {
    const viewer = await getViewer();
    if (viewer) throw redirect({ to: viewer.role === "partner" ? "/portal" : "/admin" });
    const directory = await getPublicDirectoryFn();
    if (directory.programs.length === 0) throw redirect({ to: "/login" });
    return { directory };
  },
  loader: ({ context }) => context.directory,
  // Without loader data (beforeLoad failed, e.g. the database timed out) the error page shows the
  // real error; reading the directory here would replace it with a TypeError.
  head: ({ loaderData }) => {
    if (!loaderData) return {};
    const { company } = loaderData;
    const title = company.name ? `${company.name} · Partner programs` : "Partner programs";
    const description = company.about
      ? company.about.slice(0, 200)
      : company.name
        ? `Join the ${company.name} partner program and earn commission on every referral.`
        : "Join our partner programs and earn commission on every referral.";
    return {
      meta: [
        { title },
        { name: "robots", content: "index,follow" },
        { name: "description", content: description },
        { property: "og:type", content: "website" },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        ...(company.logoUrl ? [{ property: "og:image", content: company.logoUrl }] : []),
        { name: "twitter:card", content: "summary" },
      ],
    };
  },
  component: LandingPage,
});

function pickHeadlineProgram(
  programs: readonly PublicProgramItem[],
): PublicProgramItem | undefined {
  const percentPrograms = programs.filter((item) => item.rateType === "percent");
  if (percentPrograms.length > 0) {
    return percentPrograms.toSorted((a, b) => (b.rateBps ?? 0) - (a.rateBps ?? 0))[0];
  }
  return programs.toSorted((a, b) => (b.rateAmount ?? 0) - (a.rateAmount ?? 0))[0];
}

function LandingPage() {
  const t = useTranslations("landing");
  const locale = useLocale();
  const { durationText, durationShort, formatPlatforms, formatPayoutMethods } =
    usePublicFormatters();
  const { directory } = Route.useRouteContext();
  const { company, programs, payoutDay, payoutMinimums, autoApprove, payoutMethods, platforms } =
    directory;

  const singleProgram = programs.length === 1 ? programs[0] : undefined;
  const headlineProgram = pickHeadlineProgram(programs);
  const headlineRate = headlineProgram ? formatHeadlineCommission(headlineProgram, locale) : "";
  const maxWindowDays = Math.max(...programs.map((item) => item.attributionWindowDays), 30);
  const maxDiscountBps = programs.reduce<number | null>(
    (best, item) =>
      item.discountBps && (!best || item.discountBps > best) ? item.discountBps : best,
    null,
  );
  const sampleLink = sampleReferralLink(company.websiteUrl ?? programs[0]?.destinationUrl);
  const methodsText = formatPayoutMethods(payoutMethods);
  const multiPlatformText = platforms.length > 1 ? formatPlatforms(platforms) : null;

  return (
    <main className="force-light flex min-h-screen flex-col bg-background text-foreground">
      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-8 sm:px-6 sm:py-12">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b pb-6">
          <div className="flex items-center gap-3">
            {company.logoUrl ? (
              <BrandLogo src={company.logoUrl} className="size-10 rounded-lg object-contain" />
            ) : null}
            {company.name ? (
              <span className="font-display text-2xl leading-none">{company.name}</span>
            ) : (
              <span className="font-display text-2xl leading-none">
                <BrandMark />
              </span>
            )}
          </div>
          <div className="flex items-center gap-3">
            {company.websiteUrl ? (
              <a
                href={company.websiteUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
              >
                {t("visitSite")}
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            ) : null}
            <LocaleSwitcher />
            <Button asChild variant="outline" size="sm">
              <Link to="/login">{t("signIn")}</Link>
            </Button>
          </div>
        </header>

        <div className="flex flex-1 flex-col gap-12 pt-10 pb-14">
          <section className="flex flex-col gap-6">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border bg-card px-3 py-1 font-mono text-[11px] font-semibold tracking-[0.16em] text-muted-foreground uppercase">
                {t("eyebrow")}
              </span>
              {autoApprove ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-success-soft px-3 py-1 text-xs font-semibold text-success-foreground">
                  <Sparkles className="size-3.5" aria-hidden />
                  {t("instantBadge")}
                </span>
              ) : null}
            </div>

            <div>
              <h1 className="font-display text-[clamp(36px,5.2vw,56px)] leading-[1.02] tracking-[-0.015em] text-primary">
                {company.name ? t("title", { name: company.name }) : t("titleNoName")}
              </h1>
              <p className="mt-4 max-w-2xl text-base leading-relaxed whitespace-pre-wrap text-muted-foreground sm:text-lg">
                {company.about || t("subtitle")}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {singleProgram ? (
                <Button asChild size="lg" className="rounded-full px-6">
                  <Link to="/join/$slug" params={{ slug: singleProgram.slug }}>
                    {t("ctaPrimarySingle")}
                    <ArrowRight className="size-4" aria-hidden />
                  </Link>
                </Button>
              ) : (
                <Button asChild size="lg" className="rounded-full px-6">
                  <a href="#programs">
                    {t("ctaPrimary")}
                    <ArrowRight className="size-4" aria-hidden />
                  </a>
                </Button>
              )}
              <Button asChild variant="outline" size="lg" className="rounded-full bg-card/70 px-5">
                <a href="#calculator">
                  <Calculator className="size-4" aria-hidden />
                  {t("ctaCalculator")}
                </a>
              </Button>
            </div>

            <div className="grid gap-3 pt-2 sm:grid-cols-2 lg:grid-cols-4">
              {headlineProgram ? (
                <div className="rounded-2xl border bg-card px-4 py-4">
                  <p className="font-mono text-[10px] font-semibold tracking-[0.14em] text-muted-foreground uppercase">
                    {t("kpiCommissionLabel")}
                  </p>
                  <p className="mt-1.5 font-display text-3xl leading-none text-primary">
                    {programs.length > 1 && headlineProgram.rateType === "percent"
                      ? t("kpiUpTo", { rate: headlineRate })
                      : headlineRate}
                  </p>
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {durationShort(headlineProgram.durationKind, headlineProgram.durationMonths)}
                  </p>
                </div>
              ) : null}

              <div className="rounded-2xl border bg-card px-4 py-4">
                <p className="font-mono text-[10px] font-semibold tracking-[0.14em] text-muted-foreground uppercase">
                  {t("kpiWindowLabel")}
                </p>
                <p className="mt-1.5 font-display text-3xl leading-none text-foreground">
                  {t("kpiWindowValue", { days: maxWindowDays })}
                </p>
                <p className="mt-1.5 text-xs text-muted-foreground">{t("kpiWindowSub")}</p>
              </div>

              <div className="rounded-2xl border bg-card px-4 py-4">
                <p className="font-mono text-[10px] font-semibold tracking-[0.14em] text-muted-foreground uppercase">
                  {t("kpiPayoutLabel")}
                </p>
                <p className="mt-1.5 font-display text-2xl leading-tight text-foreground sm:text-[26px]">
                  {payoutDay ? t("kpiPayoutDay", { day: payoutDay }) : t("kpiPayoutManual")}
                </p>
                <p className="mt-1.5 truncate text-xs text-muted-foreground">{methodsText}</p>
              </div>

              <div className="rounded-2xl border bg-card px-4 py-4">
                <p className="font-mono text-[10px] font-semibold tracking-[0.14em] text-muted-foreground uppercase">
                  {multiPlatformText && !autoApprove
                    ? t("kpiPlatformsLabel")
                    : t("kpiApprovalLabel")}
                </p>
                <p className="mt-1.5 font-display text-2xl leading-tight text-foreground sm:text-[26px]">
                  {autoApprove
                    ? t("kpiApprovalInstant")
                    : multiPlatformText
                      ? multiPlatformText
                      : t("kpiApprovalReview")}
                </p>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {autoApprove
                    ? t("kpiApprovalInstantSub")
                    : multiPlatformText
                      ? t("kpiPlatformsSub")
                      : t("kpiApprovalReviewSub")}
                </p>
              </div>
            </div>
          </section>

          <section id="programs" className="scroll-mt-8">
            <h2 className="mb-4 text-sm font-semibold tracking-wider text-muted-foreground uppercase">
              {t("programsHeading")}
            </h2>
            <div className={programs.length > 1 ? "grid gap-4 md:grid-cols-2" : "grid gap-4"}>
              {programs.map((program) => {
                const headline = formatHeadlineCommission(program, locale);
                const duration = durationText(program.durationKind, program.durationMonths);
                return (
                  <article
                    key={program.id}
                    className="flex flex-col justify-between gap-5 rounded-2xl border bg-card p-6 transition-colors hover:border-primary/40"
                  >
                    <div>
                      <h3 className="font-display text-2xl leading-tight">{program.name}</h3>

                      <div className="mt-4 flex flex-wrap items-baseline gap-2.5">
                        <span className="font-display text-4xl leading-none text-primary sm:text-5xl">
                          {headline}
                        </span>
                        <span className="text-sm text-muted-foreground">{duration}</span>
                      </div>

                      {program.discountBps ? (
                        <div className="mt-4 inline-flex items-center gap-2 rounded-xl border border-sun/35 bg-secondary/75 px-3 py-1.5 text-xs font-semibold text-foreground">
                          <Gift className="size-3.5 text-sun" aria-hidden />
                          {t("discountBadge", { percent: formatPercent(program.discountBps) })}
                        </div>
                      ) : null}

                      {program.description ? (
                        <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
                          {program.description}
                        </p>
                      ) : null}

                      <div className="mt-4 flex flex-wrap gap-2 text-xs text-muted-foreground">
                        <span className="rounded-full border bg-background/60 px-2.5 py-0.5">
                          {t("windowBadge", { days: program.attributionWindowDays })}
                        </span>
                        <span className="rounded-full border bg-background/60 px-2.5 py-0.5">
                          {program.holdDays > 0
                            ? t("holdBadge", { days: program.holdDays })
                            : t("noHoldBadge")}
                        </span>
                        <span className="rounded-full border bg-background/60 px-2.5 py-0.5">
                          {t("customCodeBadge")}
                        </span>
                      </div>
                    </div>

                    <div>
                      <Button
                        asChild
                        variant={programs.length > 1 ? "outline" : "default"}
                        className="w-full rounded-full sm:w-auto"
                      >
                        <Link to="/join/$slug" params={{ slug: program.slug }}>
                          {t("apply")}
                          <ArrowRight className="size-4" aria-hidden />
                        </Link>
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <section id="calculator" className="scroll-mt-8">
            <ProgramEarningsCalculator
              programs={programs}
              cta={(program) => (
                <Link
                  to="/join/$slug"
                  params={{ slug: program.slug }}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-full bg-[#fcebd2] px-5 text-sm font-semibold text-[#17183b] transition-opacity hover:opacity-90"
                >
                  {t("applyProgram", { program: program.name })}
                  <ArrowRight className="size-4" aria-hidden />
                </Link>
              )}
            />
          </section>

          <HowItWorksSection
            autoApprove={autoApprove}
            sampleLink={sampleLink}
            hasDiscount={Boolean(maxDiscountBps)}
            payoutDay={payoutDay}
            payoutMethods={payoutMethods}
          />

          <PartnerPerksGrid
            platforms={platforms}
            payoutMethods={payoutMethods}
            payoutDay={payoutDay}
            payoutMinimums={payoutMinimums}
            maxWindowDays={maxWindowDays}
            maxDiscountBps={maxDiscountBps}
          />

          <DynamicProgramFaq
            programs={programs}
            autoApprove={autoApprove}
            payoutDay={payoutDay}
            payoutMinimums={payoutMinimums}
            payoutMethods={payoutMethods}
            platforms={platforms}
          />
        </div>

        <PoweredByFooter className="mt-auto justify-start border-t pt-6" />
      </div>
    </main>
  );
}
