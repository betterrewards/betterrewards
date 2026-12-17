import { createFileRoute, redirect, useNavigate, useRouter } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, Check, Circle, Clock, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { ApplyForm } from "~/components/apply-form";
import { Card, CopyField, Empty, StatusBadge, useAction } from "~/components/kit";
import { LinkBuilder } from "~/components/link-builder";
import { OnboardingFrame, type OnboardingStepItem } from "~/components/onboarding-frame";
import { PartnerProfileForm } from "~/components/partner-profile-form";
import { PayeeMethodFields, type PayeeMethodOption } from "~/components/portal";
import type { StructuredPayee } from "~/lib/payee-structured";
import { Button } from "~/components/ui/button";
import { formatDateTime, formatMoney, useDisplayTimeZone } from "~/lib/format";
import { PARTNER_ONBOARDING_STEPS, type PartnerOnboardingStep } from "~/lib/onboarding";
import { completePartnerOnboardingFn, getPartnerOnboardingFn } from "~/server/fns/onboarding";
import { savePayeeFn } from "~/server/fns/portal";
import { getViewer } from "~/server/fns/session";

export const Route = createFileRoute("/portal_/onboarding")({
  validateSearch: z.object({
    step: z.enum(PARTNER_ONBOARDING_STEPS).optional(),
    /** Program id to preselect (the program the partner came from). */
    program: z.string().max(64).optional(),
  }),
  beforeLoad: async ({ location }) => {
    const viewer = await getViewer();
    if (!viewer) throw redirect({ to: "/login", search: { next: location.href } });
    if (viewer.role !== "partner") throw redirect({ to: "/admin" });
    return { viewer };
  },
  loader: () => getPartnerOnboardingFn(),
  component: PartnerOnboardingPage,
});

function defaultPartnerStep(status: {
  profileDone: boolean;
  programDone: boolean;
  payoutDone: boolean;
}): PartnerOnboardingStep {
  if (!status.profileDone) return "profile";
  if (!status.programDone) return "program";
  if (!status.payoutDone) return "payout";
  return "share";
}

const LINK_TEST_MS = 60_000;

function clampPartnerStep(
  requested: PartnerOnboardingStep | undefined,
  status: { profileDone: boolean; programDone: boolean; payoutDone: boolean },
): PartnerOnboardingStep {
  const step = requested ?? defaultPartnerStep(status);
  // Key steps (profile, program) cannot be bypassed. The payout method is optional until the
  // first payout, so a partner gets their link before handing over bank details.
  if (!status.profileDone && step !== "profile") return "profile";
  if (!status.programDone && (step === "payout" || step === "share")) return "program";
  return step;
}

function PartnerOnboardingPage() {
  const t = useTranslations("onboarding.partner");
  const tp = useTranslations("portal");
  const tpr = useTranslations("programs");
  const tj = useTranslations("join");
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const router = useRouter();
  const navigate = useNavigate({ from: Route.fullPath });
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const { run, pending } = useAction();

  const currentStep = clampPartnerStep(search.step, data.status);
  const [cameFromProgramStep, setCameFromProgramStep] = useState(false);
  const goTo = (step: PartnerOnboardingStep) => {
    if (step === "program") setCameFromProgramStep(true);
    void navigate({ search: (prev) => ({ ...prev, step }) });
  };

  // Step 2: selected program to apply (the one the partner came from, if any)
  const [selectedSlug, setSelectedSlug] = useState<string | null>(
    (data.openPrograms.find((program) => program.id === search.program) ?? data.openPrograms[0])
      ?.slug ?? null,
  );

  // Step 4: link test. Opening the link records a click; watch for it for a minute.
  const [testSince, setTestSince] = useState<number | null>(null);
  const lastClickAt = data.share?.lastClickAt ? new Date(data.share.lastClickAt).getTime() : null;
  const testSeen = testSince !== null && lastClickAt !== null && lastClickAt >= testSince;
  const [testTimedOut, setTestTimedOut] = useState(false);
  const testWaiting = testSince !== null && !testSeen && !testTimedOut;
  useEffect(() => {
    if (!testWaiting) return undefined;
    const timer = setInterval(() => void router.invalidate(), 2500);
    const stop = setTimeout(() => setTestTimedOut(true), LINK_TEST_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [testWaiting, router]);

  // Step 3: Payout method form state
  const allowedMethods = data.availablePayeeMethods;
  const initialMethod: PayeeMethodOption =
    data.payee && allowedMethods.includes(data.payee.method)
      ? data.payee.method
      : (allowedMethods[0] ?? "paypal");
  const [method, setMethod] = useState<PayeeMethodOption>(initialMethod);
  const [details, setDetails] = useState(data.payee?.details ?? "");
  const [structured, setStructured] = useState<StructuredPayee | null>(
    data.payee?.structured ?? null,
  );
  const [legalName, setLegalName] = useState(data.payee?.legalName ?? "");
  const [taxId, setTaxId] = useState(data.payee?.taxId ?? "");

  // Partners who already applied on `/join/$slug` skip the program step, so show a clean 3-step flow.
  const hideProgramStep =
    Boolean(search.program) && data.status.programDone && !cameFromProgramStep;
  // Partners who applied on the join page already gave their profile there; the step is done.
  const hideProfileStep = data.status.profileDone && data.status.programDone;
  const steps: OnboardingStepItem[] = [
    ...(hideProfileStep
      ? []
      : [
          {
            key: "profile",
            label: t("steps.profile"),
            done: data.status.profileDone,
            required: true,
          },
        ]),
    ...(hideProgramStep
      ? []
      : [
          {
            key: "program",
            label: t("steps.program"),
            done: data.status.programDone,
            required: true,
            locked: !data.status.profileDone,
          },
        ]),
    {
      key: "payout",
      label: t("steps.payout"),
      done: data.status.payoutDone,
      locked: !data.status.profileDone || !data.status.programDone,
    },
    {
      key: "share",
      label: data.status.hasApprovedProgram ? t("steps.share") : t("steps.review"),
      done: Boolean(data.status.completedAt),
      locked: !data.status.profileDone || !data.status.programDone,
    },
  ];

  const formatProgramTerms = (program: {
    rateType: "percent" | "flat";
    rateBps: number | null;
    rateAmount: number | null;
    rateCurrency: string | null;
    durationKind: "first_payment" | "fixed_months" | "lifetime";
    durationMonths: number | null;
  }) => {
    const rate =
      program.rateType === "percent"
        ? `${(program.rateBps ?? 0) / 100}%`
        : formatMoney(program.rateAmount ?? 0, program.rateCurrency ?? "usd", locale);
    const duration =
      program.durationKind === "first_payment"
        ? tpr("firstPayment")
        : program.durationKind === "lifetime"
          ? tpr("lifetime")
          : tpr("monthsCount", { months: Number(program.durationMonths) });
    return `${rate} · ${duration}`;
  };

  return (
    <OnboardingFrame
      eyebrow={t("eyebrow")}
      company={data.company.name || data.company.logoUrl ? data.company : null}
      steps={steps}
      currentStep={currentStep}
      onSelectStep={(key) => {
        const next = PARTNER_ONBOARDING_STEPS.find((item) => item === key);
        if (next) goTo(next);
      }}
    >
      {currentStep === "profile" ? (
        <Card title={data.status.reviewRequired ? t("profile.title") : t("profile.titleQuick")}>
          <p className="mb-5 text-sm text-muted-foreground">
            {data.status.reviewRequired ? t("profile.description") : t("profile.descriptionQuick")}
          </p>
          <PartnerProfileForm
            defaultName={data.user.name}
            defaultBio={data.applicationNote}
            initialProfile={data.profile}
            submitLabel={t("saveAndContinue")}
            requireDetails={data.status.reviewRequired}
            requireProof={data.status.requireProof}
            onSaved={() => {
              // Partners who applied on the join page skip straight past the program step.
              void router
                .invalidate()
                .then(() => goTo(data.status.programDone ? "payout" : "program"));
            }}
          />
        </Card>
      ) : null}

      {currentStep === "program" ? (
        <Card title={t("program.title")}>
          <p className="mb-4 text-sm text-muted-foreground">{t("program.description")}</p>
          {data.memberships.length > 0 ? (
            <div className="grid gap-4">
              <ul className="m-0 grid list-none gap-3 p-0">
                {data.memberships.map((row) => (
                  <li
                    key={row.partnerId}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/20 p-4"
                  >
                    <div>
                      <div className="font-semibold">{row.program.name}</div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {formatProgramTerms(row.program)}
                        {row.program.discountBps
                          ? ` · ${tj("discount", { percent: `${row.program.discountBps / 100}%` })}`
                          : ""}
                      </div>
                    </div>
                    <StatusBadge state={row.status} />
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                <Button type="button" variant="outline" onClick={() => goTo("profile")}>
                  {t("back")}
                </Button>
                <Button type="button" onClick={() => goTo("payout")}>
                  {t("continue")}
                  <ArrowRight className="size-4" aria-hidden />
                </Button>
              </div>
            </div>
          ) : data.openPrograms.length === 0 ? (
            <div className="grid gap-4">
              <Empty>{tp("noOpenPrograms")}</Empty>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                <Button type="button" variant="outline" onClick={() => goTo("profile")}>
                  {t("back")}
                </Button>
                <Button type="button" onClick={() => goTo("payout")}>
                  {t("continue")}
                  <ArrowRight className="size-4" aria-hidden />
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid gap-4">
              <ul className="m-0 grid list-none gap-3 p-0">
                {data.openPrograms.map((program) => {
                  const selected = selectedSlug === program.slug;
                  return (
                    <li
                      key={program.id}
                      className={`rounded-xl border p-4 ${selected ? "border-primary bg-secondary/25" : ""}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="font-semibold">{program.name}</div>
                          <div className="mt-0.5 text-xs font-medium text-primary">
                            {formatProgramTerms(program)}
                          </div>
                          {program.description ? (
                            <p className="mt-1.5 text-xs text-muted-foreground">
                              {program.description}
                            </p>
                          ) : null}
                        </div>
                        {!selected ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setSelectedSlug(program.slug)}
                          >
                            {t("program.select")}
                          </Button>
                        ) : null}
                      </div>
                      {selected ? (
                        <div className="mt-4 grid gap-4 border-t pt-4">
                          <dl className="m-0 grid gap-1.5 rounded-lg border bg-card/70 px-3 py-2.5 text-xs sm:grid-cols-2">
                            <div className="flex justify-between gap-2">
                              <dt className="text-muted-foreground">{tj("termHold")}</dt>
                              <dd className="m-0 font-medium">
                                {program.holdDays > 0 ? `${program.holdDays}d` : tj("termHoldNone")}
                              </dd>
                            </div>
                            <div className="flex justify-between gap-2">
                              <dt className="text-muted-foreground">{tj("termWindow")}</dt>
                              <dd className="m-0 font-medium">{program.attributionWindowDays}d</dd>
                            </div>
                            <div className="flex justify-between gap-2">
                              <dt className="text-muted-foreground">{tj("termMinimum")}</dt>
                              <dd className="m-0 font-medium">
                                {Object.entries(data.company.payoutMinimums).filter(
                                  ([, amount]) => amount > 0,
                                ).length > 0
                                  ? Object.entries(data.company.payoutMinimums)
                                      .filter(([, amount]) => amount > 0)
                                      .map(([currency, amount]) =>
                                        formatMoney(amount, currency, locale),
                                      )
                                      .join(", ")
                                  : tj("termMinimumNone")}
                              </dd>
                            </div>
                            <div className="flex justify-between gap-2">
                              <dt className="text-muted-foreground">{tj("termPayout")}</dt>
                              <dd className="m-0 font-medium">
                                {data.company.payoutDay
                                  ? tj("termPayoutDay", { day: data.company.payoutDay })
                                  : tj("termPayoutManual")}
                              </dd>
                            </div>
                          </dl>
                          <ApplyForm
                            programSlug={program.slug}
                            defaultName={data.user.name}
                            defaultNote={data.profile?.bio ?? null}
                            hideProfileFields
                            submitLabel={t("program.applyAndContinue")}
                            terms={data.terms}
                            hasDiscount={Boolean(program.discountBps)}
                            onApplied={() => {
                              void router.invalidate().then(() => goTo("payout"));
                            }}
                          />
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                <Button type="button" variant="outline" onClick={() => goTo("profile")}>
                  {t("back")}
                </Button>
                <span className="text-xs text-muted-foreground">{t("requiredNotice")}</span>
              </div>
            </div>
          )}
        </Card>
      ) : null}

      {currentStep === "payout" ? (
        <Card
          title={t("payout.title")}
          actions={
            <span className="rounded-full border bg-muted/50 px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
              {t("payout.optionalNotice")}
            </span>
          }
        >
          <p className="mb-4 text-sm text-muted-foreground">{t("payout.description")}</p>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void run(
                () =>
                  savePayeeFn({
                    data: {
                      method,
                      details,
                      structured:
                        method === "bank_transfer" || method === "alipay" ? structured : null,
                      legalName: legalName.trim() || null,
                      taxId: taxId.trim() || null,
                    },
                  }),
                tc("saved"),
              ).then((result) => {
                if (result?.ok) goTo("share");
              });
            }}
          >
            <PayeeMethodFields
              availableMethods={allowedMethods}
              method={method}
              onMethodChange={setMethod}
              details={details}
              onDetailsChange={setDetails}
              structured={structured}
              onStructuredChange={setStructured}
              legalName={legalName}
              onLegalNameChange={setLegalName}
              taxId={taxId}
              onTaxIdChange={setTaxId}
              idPrefix="ob-payee"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
              <Button
                type="button"
                variant="outline"
                onClick={() => goTo(cameFromProgramStep ? "program" : "profile")}
              >
                {t("back")}
              </Button>
              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" onClick={() => goTo("share")}>
                  {t("payout.skipForNow")}
                </Button>
                <Button type="submit" disabled={pending}>
                  {t("saveAndContinue")}
                  <ArrowRight className="size-4" aria-hidden />
                </Button>
              </div>
            </div>
          </form>
        </Card>
      ) : null}

      {currentStep === "share" ? (
        <div className="grid gap-4">
          {data.share ? (
            <>
              <Card title={t("share.approvedTitle")}>
                <p className="text-sm text-muted-foreground">
                  {t("share.approvedDescription", { program: data.share.programName })}
                </p>
                {data.share.promoNotes ? (
                  <div className="mt-4 rounded-xl border bg-muted/30 p-3 text-sm whitespace-pre-wrap">
                    <div className="mb-1 text-xs font-semibold text-muted-foreground">
                      {tpr("promoNotes")}
                    </div>
                    {data.share.promoNotes}
                  </div>
                ) : null}
              </Card>
              {data.share.via ? (
                <LinkBuilder baseLink={data.share.via}>
                  {data.share.short || data.share.promoCode ? (
                    <>
                      {data.share.short ? (
                        <div className="min-w-0">
                          <div className="mb-1 text-xs text-muted-foreground">
                            {tp("shortLink")}
                          </div>
                          <CopyField value={data.share.short} label={tp("copyShortLink")} />
                        </div>
                      ) : null}
                      {data.share.promoCode ? (
                        <div className="min-w-0">
                          <div className="mb-1 text-xs text-muted-foreground">
                            {tp("promotionCode")}
                          </div>
                          <CopyField value={data.share.promoCode} label={tp("copyPromoCode")} />
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </LinkBuilder>
              ) : null}
              {data.share.via ? (
                <Card title={t("share.testTitle")}>
                  <p className="mb-3 text-sm text-muted-foreground">{t("share.testHint")}</p>
                  <div className="flex flex-wrap items-center gap-3">
                    <Button asChild variant="outline" size="sm">
                      <a
                        href={data.share.via}
                        target="_blank"
                        rel="noreferrer"
                        onClick={() => {
                          setTestTimedOut(false);
                          setTestSince(Date.now() - 2000);
                        }}
                      >
                        {t("share.testOpen")}
                        <ExternalLink className="size-3.5" aria-hidden />
                      </a>
                    </Button>
                    <p role="status" data-testid="link-test-status" className="text-sm">
                      {testWaiting
                        ? t("share.testWaiting")
                        : testSince !== null && !testSeen
                          ? t("share.testTimeout", { company: data.company.name })
                          : data.share.lastClickAt
                            ? t("share.testSeen", {
                                date: formatDateTime(data.share.lastClickAt, locale, timeZone),
                              })
                            : t("share.testNone")}
                    </p>
                  </div>
                </Card>
              ) : null}
              <Card title={t("share.timelineTitle")}>
                <ul className="m-0 grid list-disc gap-1.5 pl-5 text-sm text-muted-foreground">
                  <li>{t("share.timelineHold", { days: data.share.holdDays })}</li>
                  <li>
                    {data.company.payoutDay
                      ? t("share.timelineDay", { day: data.company.payoutDay })
                      : t("share.timelineManual", { company: data.company.name })}
                  </li>
                  {!data.status.payoutDone ? (
                    <li className="flex flex-wrap items-center gap-2">
                      <span>{t("share.checkPayoutMissing")}</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="link"
                        className="h-auto p-0 text-xs"
                        onClick={() => goTo("payout")}
                      >
                        {t("share.addPayoutNow")}
                      </Button>
                    </li>
                  ) : null}
                  {Object.keys(data.company.payoutMinimums).length > 0 ? (
                    <li>
                      {t("share.timelineMinimum", {
                        amounts: Object.entries(data.company.payoutMinimums)
                          .map(([currency, amount]) => formatMoney(amount, currency, locale))
                          .join(" / "),
                      })}
                    </li>
                  ) : null}
                </ul>
              </Card>
            </>
          ) : (
            <Card title={t("share.pendingTitle")}>
              <div className="flex items-start gap-3 rounded-xl border bg-muted/30 p-4">
                <Clock className="mt-0.5 size-5 flex-none text-primary" aria-hidden />
                <div className="text-sm">
                  <p className="font-medium">{t("share.pendingHeading")}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("share.pendingDescription", {
                      channels: data.profile?.channels.length ?? 0,
                      proofs:
                        (data.profile?.proofFiles.length ?? 0) +
                        (data.profile?.proofLinks.length ?? 0),
                    })}
                  </p>
                </div>
              </div>
              <ul className="mt-4 grid gap-2 text-sm">
                <li className="flex items-center gap-2">
                  <Check className="size-4 text-chart-3" aria-hidden />
                  {t("share.checkProfile")}
                </li>
                <li className="flex items-center gap-2">
                  <Check className="size-4 text-chart-3" aria-hidden />
                  {t("share.checkProgram")}
                </li>
                <li className="flex flex-wrap items-center gap-2">
                  {data.status.payoutDone ? (
                    <Check className="size-4 text-chart-3" aria-hidden />
                  ) : (
                    <Circle className="size-4 text-muted-foreground" aria-hidden />
                  )}
                  <span>
                    {data.status.payoutDone
                      ? t("share.checkPayout")
                      : t("share.checkPayoutMissing")}
                  </span>
                  {!data.status.payoutDone ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="link"
                      className="h-auto p-0 text-xs"
                      onClick={() => goTo("payout")}
                    >
                      {t("share.addPayoutNow")}
                    </Button>
                  ) : null}
                </li>
              </ul>
              {data.canLinkNetwork ? (
                <a
                  href="/api/network/link-account"
                  className="mt-4 flex items-center justify-between gap-2 rounded-xl border bg-secondary px-4 py-3 text-sm font-medium hover:opacity-85"
                >
                  {t("share.linkNetwork")}
                  <ArrowUpRight className="size-4 flex-none" aria-hidden />
                </a>
              ) : null}
              <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                <Button type="button" variant="outline" onClick={() => goTo("payout")}>
                  {t("back")}
                </Button>
                <Button
                  type="button"
                  disabled={pending}
                  onClick={() =>
                    void run(() => completePartnerOnboardingFn()).then((result) => {
                      if (result?.ok) void router.navigate({ to: "/portal" });
                    })
                  }
                >
                  {t("share.finish")}
                  <ArrowRight className="size-4" aria-hidden />
                </Button>
              </div>
            </Card>
          )}

          {data.share ? (
            <>
              {data.canLinkNetwork ? (
                <a
                  href="/api/network/link-account"
                  className="flex items-center justify-between gap-2 rounded-xl border bg-secondary px-4 py-3 text-sm font-medium hover:opacity-85"
                >
                  {t("share.linkNetwork")}
                  <ArrowUpRight className="size-4 flex-none" aria-hidden />
                </a>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => goTo("payout")}>
                  {t("back")}
                </Button>
                <Button
                  type="button"
                  disabled={pending}
                  onClick={() =>
                    void run(() => completePartnerOnboardingFn()).then((result) => {
                      if (result?.ok) void router.navigate({ to: "/portal" });
                    })
                  }
                >
                  {t("share.finish")}
                  <ArrowRight className="size-4" aria-hidden />
                </Button>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </OnboardingFrame>
  );
}
