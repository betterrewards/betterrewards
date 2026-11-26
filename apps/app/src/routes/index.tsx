import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { ArrowRight, ExternalLink } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { BrandLogo, BrandMark } from "~/components/brand";
import { LocaleSwitcher } from "~/components/locale-switcher";
import { Button } from "~/components/ui/button";
import { formatMoney } from "~/lib/format";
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
  head: ({ match }) => {
    const company = match.context.directory.company;
    const title = company.name ? `${company.name} · Partner programs` : "Partner programs";
    return {
      meta: [
        { title },
        ...(company.about ? [{ name: "description", content: company.about.slice(0, 200) }] : []),
      ],
    };
  },
  component: LandingPage,
});

function LandingPage() {
  const t = useTranslations("landing");
  const tj = useTranslations("join");
  const locale = useLocale();
  const { directory } = Route.useRouteContext();
  const { company, programs } = directory;

  return (
    <main className="force-light min-h-screen bg-background text-foreground">
      <div className="mx-auto flex max-w-4xl flex-col px-4 py-8 sm:px-6 sm:py-12">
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

        <section className="py-10">
          <h1 className="font-display text-[clamp(32px,4.5vw,48px)] leading-[1.06] tracking-[-0.01em] text-primary">
            {company.name ? t("title", { name: company.name }) : t("titleNoName")}
          </h1>
          <p className="mt-4 max-w-2xl text-base whitespace-pre-wrap text-muted-foreground">
            {company.about || t("subtitle")}
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-sm font-semibold tracking-wider text-muted-foreground uppercase">
            {t("programsHeading")}
          </h2>
          <div className="grid gap-4 md:grid-cols-2">
            {programs.map((program) => {
              const rate =
                program.rateType === "percent"
                  ? tj("earn", { rate: `${(program.rateBps ?? 0) / 100}%` })
                  : tj("earnFlat", {
                      amount: formatMoney(
                        program.rateAmount ?? 0,
                        program.rateCurrency ?? "usd",
                        locale,
                      ),
                    });
              const duration =
                program.durationKind === "first_payment"
                  ? tj("durationFirst")
                  : program.durationKind === "fixed_months"
                    ? tj("durationMonths", { months: program.durationMonths ?? 0 })
                    : tj("durationLifetime");
              return (
                <article
                  key={program.id}
                  className="flex flex-col justify-between rounded-2xl border bg-card p-5"
                >
                  <div>
                    <h3 className="font-display text-xl leading-tight">{program.name}</h3>
                    <p className="mt-2 text-sm font-medium text-primary">
                      {rate} {duration}
                    </p>
                    {program.description ? (
                      <p className="mt-2 text-sm text-muted-foreground">{program.description}</p>
                    ) : null}
                    <div className="mt-4 flex flex-wrap gap-2 text-xs text-muted-foreground">
                      {program.discountBps ? (
                        <span className="rounded-full border bg-muted/50 px-2.5 py-0.5 font-medium text-foreground">
                          {t("discountBadge", { percent: `${program.discountBps / 100}%` })}
                        </span>
                      ) : null}
                      <span className="rounded-full border px-2.5 py-0.5">
                        {t("windowBadge", { days: program.attributionWindowDays })}
                      </span>
                      {program.holdDays > 0 ? (
                        <span className="rounded-full border px-2.5 py-0.5">
                          {t("holdBadge", { days: program.holdDays })}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="mt-5">
                    <Button asChild className="w-full sm:w-auto">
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

        {company.name ? null : (
          <footer className="mt-14 border-t pt-6 text-xs text-muted-foreground">
            {t("poweredBy")}
          </footer>
        )}
      </div>
    </main>
  );
}
