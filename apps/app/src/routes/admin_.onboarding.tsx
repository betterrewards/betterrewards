import { formatMinorUnits, parseMajorUnits } from "@betterrewards/core";
import type { BillingProvider } from "@betterrewards/protocol";
import { createFileRoute, redirect, useNavigate, useRouter } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Circle,
  CreditCard,
  ExternalLink,
  Globe,
  Smartphone,
  Sparkles,
} from "lucide-react";
import { Fragment, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { AppStoreConnect } from "~/components/app-store-connect";
import { BrandLogo } from "~/components/brand";
import { BrandLogoField } from "~/components/brand-logo-field";
import { GooglePlayConnect } from "~/components/google-play-connect";
import { RevenueCatConnect } from "~/components/revenuecat-connect";
import {
  Card,
  CopyField,
  Field,
  nativeSelectClass,
  StatusBadge,
  useAction,
} from "~/components/kit";
import { CodeBlock, InstallGuide } from "~/components/install-guide";
import { LinkSettings } from "~/components/link-settings";
import { StripeConnect } from "~/components/stripe-connect";
import { WebBillingConnect } from "~/components/web-billing-connect";
import { OnboardingFrame, type OnboardingStepItem } from "~/components/onboarding-frame";
import {
  DiscountFields,
  type DiscountForm,
  DiscountPreview,
  discountTerms,
  ProgramProductsField,
  selectedPeriods,
  type StoreSelection,
} from "~/components/program-products";
import { PayoutChannelsPanel } from "~/components/payout-channels-panel";
import { PayoutMinimumsField } from "~/components/payout-minimums-field";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { DOCS } from "~/lib/docs";
import { describeDiscount } from "~/lib/referral-discount";
import { formatDateTime, formatMoney, useDisplayTimeZone } from "~/lib/format";
import { isDisplayableLogoUrl } from "~/lib/logo";
import {
  ADMIN_ONBOARDING_STEPS,
  PROGRAM_TEMPLATES,
  type AdminOnboardingStep,
} from "~/lib/onboarding";
import {
  BILLING_PROVIDER_PREFERENCE,
  billingProviderInfo,
  firstBillingProvider,
  isAppOnlyBilling,
  primaryBillingProvider,
  readyBillingProviders,
} from "~/lib/billing-providers";
import { API_PAYOUT_PROVIDERS, payoutChannel } from "~/lib/payout-channels";
import { checkStripeFn, importCatalogFn } from "~/server/billing/providers/stripe/fns";
import {
  createProgramFn,
  invitePartnersFn,
  updateProgramFn,
  updateSettingsFn,
} from "~/server/fns/admin";
import { completeAdminOnboardingFn, getAdminOnboardingFn } from "~/server/fns/onboarding";
import { getViewer } from "~/server/fns/session";

export const Route = createFileRoute("/admin_/onboarding")({
  validateSearch: z.object({
    step: z
      .enum([...ADMIN_ONBOARDING_STEPS, "stripe"])
      .optional()
      .transform((value): AdminOnboardingStep | undefined =>
        value === "stripe" ? "billing" : value,
      ),
  }),
  beforeLoad: async ({ location }) => {
    const viewer = await getViewer();
    if (!viewer) throw redirect({ to: "/login", search: { next: location.href } });
    if (viewer.role === "partner") throw redirect({ to: "/portal" });
    if (viewer.role !== "owner") throw redirect({ to: "/admin" });
    return { viewer };
  },
  loader: () => getAdminOnboardingFn(),
  component: AdminOnboardingPage,
});

const billingTracking = (provider: BillingProvider) => billingProviderInfo(provider).tracking;

/** Each billing provider's card text in the `onboarding.admin.billing.providers` messages. */
const BILLING_CARD_TEXT = {
  stripe: "stripe",
  paddle: "paddle",
  polar: "polar",
  creem: "creem",
  dodo: "dodo",
  app_store: "apple",
  google_play: "googlePlay",
  revenuecat: "revenueCat",
} as const satisfies Record<BillingProvider, string>;

type StepStatus = {
  brandDone: boolean;
  billingProviders: Record<BillingProvider, boolean>;
  billingDone: boolean;
  programDone: boolean;
  installDone: boolean;
  attributionDone: boolean;
  mobileEventsDone: boolean;
};

/** Resumes at the first unfinished step, in the order the stepper shows. */
function defaultStep(status: StepStatus): AdminOnboardingStep {
  if (!status.brandDone) return "brand";
  if (!status.billingDone && !status.programDone) return "billing";
  if (!status.programDone) return "program";
  const appOnly = isAppOnlyBilling(status.billingProviders);
  if (appOnly ? !status.mobileEventsDone : !status.installDone) return "install";
  if (!status.attributionDone) return "install";
  return "launch";
}

function clampStep(requested: AdminOnboardingStep | undefined, status: StepStatus) {
  const step = requested ?? defaultStep(status);
  // Key steps (brand & program) cannot be bypassed.
  if (!status.brandDone && step !== "brand") return "brand";
  if (!status.programDone && (step === "install" || step === "payouts" || step === "launch")) {
    return "program";
  }
  return step;
}

type ProgramForm = {
  name: string;
  destinationUrl: string;
  description: string;
  promoNotes: string;
  slug: string;
  rateType: "percent" | "flat";
  percent: string;
  flatAmount: string;
  flatCurrency: string;
  durationKind: "first_payment" | "fixed_months" | "lifetime";
  months: string;
  holdDays: string;
  windowDays: string;
  attributionModel: "last_click" | "first_click";
  discount: boolean;
  discountPercent: string;
  /** 1 = first payment; up to 12 (yearly plans: their first year). */
  discountMonths: string;
  eligible: string[];
  storeProducts: StoreSelection[];
};

type TemplateFields = Pick<
  ProgramForm,
  | "rateType"
  | "percent"
  | "flatAmount"
  | "flatCurrency"
  | "durationKind"
  | "months"
  | "holdDays"
  | "windowDays"
>;

function templateFields(tpl: (typeof PROGRAM_TEMPLATES)[number]): TemplateFields {
  return {
    rateType: tpl.rateType,
    percent: tpl.percent,
    flatAmount: tpl.flatAmount,
    flatCurrency: tpl.flatCurrency,
    durationKind: tpl.durationKind,
    months: tpl.months,
    holdDays: tpl.holdDays,
    windowDays: tpl.windowDays,
  };
}

function matchesTemplate(form: ProgramForm, tpl: (typeof PROGRAM_TEMPLATES)[number]): boolean {
  const fields = templateFields(tpl);
  if (form.rateType !== fields.rateType || form.durationKind !== fields.durationKind) return false;
  if (form.holdDays !== fields.holdDays || form.windowDays !== fields.windowDays) return false;
  if (fields.durationKind === "fixed_months" && form.months !== fields.months) return false;
  return fields.rateType === "percent"
    ? form.percent === fields.percent
    : form.flatAmount === fields.flatAmount && form.flatCurrency === fields.flatCurrency;
}

function AdminOnboardingPage() {
  const t = useTranslations("onboarding.admin");
  const ts = useTranslations("settings");
  const tp = useTranslations("programs");
  const tst = useTranslations("stripe");
  const tsc = useTranslations("stripeConnect");
  const tpt = useTranslations("partners");
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const router = useRouter();
  const navigate = useNavigate({ from: Route.fullPath });
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const { run, pending } = useAction();

  const currentStep = clampStep(search.step, data.status);
  const primaryProgram = data.activePrograms[0] ?? null;

  // Step 1: Brand. Payout rules start from defaults and sit behind "advanced".
  const [businessName, setBusinessName] = useState(data.settings?.businessName ?? "");
  const [websiteUrl, setWebsiteUrl] = useState(data.settings?.websiteUrl ?? "");
  const [logoUrl, setLogoUrl] = useState(data.settings?.logoUrl ?? "");
  const [about, setAbout] = useState(data.settings?.about ?? "");
  const [partnerTerms, setPartnerTerms] = useState(data.settings?.partnerTerms ?? "");
  const [autoApprove, setAutoApprove] = useState(data.settings?.autoApprovePartners ?? false);
  const [payoutDay, setPayoutDay] = useState(String(data.settings?.payoutDay ?? "1"));
  const savedMinimums = data.settings?.payoutMinimums ?? {};
  const [minimums, setMinimums] = useState<Record<string, number>>(
    Object.keys(savedMinimums).length > 0 ? savedMinimums : { usd: 2500 },
  );

  // Step 3: First program, prefilled from the existing one so its terms stay editable.
  const firstTemplate = PROGRAM_TEMPLATES[0];
  const [programForm, setProgramForm] = useState<ProgramForm>(() =>
    primaryProgram
      ? {
          name: primaryProgram.name,
          destinationUrl: primaryProgram.destinationUrl,
          description: primaryProgram.description ?? "",
          promoNotes: primaryProgram.promoNotes ?? "",
          slug: primaryProgram.slug,
          rateType: primaryProgram.rateType,
          percent: String((primaryProgram.rateBps ?? 0) / 100),
          flatAmount: formatMinorUnits(
            primaryProgram.rateAmount ?? 0,
            primaryProgram.rateCurrency ?? "usd",
          ),
          flatCurrency: primaryProgram.rateCurrency ?? "usd",
          durationKind: primaryProgram.durationKind,
          months: String(primaryProgram.durationMonths ?? 12),
          holdDays: String(primaryProgram.holdDays),
          windowDays: String(primaryProgram.attributionWindowDays),
          attributionModel: primaryProgram.attributionModel,
          discount: false,
          discountPercent: "10",
          discountMonths: "1",
          eligible: primaryProgram.webProductIds,
          storeProducts: primaryProgram.storeProducts,
        }
      : {
          name: tp("defaultName"),
          destinationUrl: data.settings?.websiteUrl ?? "https://",
          description: "",
          promoNotes: "",
          slug: "",
          ...templateFields(firstTemplate),
          attributionModel: "last_click",
          discount: false,
          discountPercent: "10",
          discountMonths: "1",
          eligible: [],
          storeProducts: [],
        },
  );
  const discountForm: DiscountForm = {
    enabled: programForm.discount,
    percent: programForm.discountPercent,
    months: programForm.discountMonths,
  };
  const programPeriods = selectedPeriods(
    data.webCatalog,
    programForm.eligible,
    data.storeCatalog,
    programForm.storeProducts,
  );
  const setField = <K extends keyof ProgramForm>(key: K, value: ProgramForm[K]) =>
    setProgramForm((prev) => ({ ...prev, [key]: value }));

  // Step 2: Selected optional billing provider tab
  const bp = data.status.billingProviders;
  const [billingProvider, setBillingProvider] = useState<BillingProvider>(() =>
    primaryBillingProvider(bp),
  );

  // Step 2 product form: which providers are primary. Defaults follow what is already
  // connected (Stripe → web), so returning owners land on the right shape.
  const [billingForm, setBillingForm] = useState<"web" | "mobile" | "both">(() =>
    billingTracking(billingProvider) === "web" ? "web" : "mobile",
  );
  const pickBillingForm = (form: "web" | "mobile" | "both") => {
    setBillingForm(form);
    if (form === "web") setBillingProvider(firstBillingProvider("web"));
    else if (form === "mobile" && billingTracking(billingProvider) === "web") {
      setBillingProvider(firstBillingProvider("app"));
    }
  };

  // Step 4: Selected tracking platform tab (Web vs Mobile)
  // Follows what is connected until the owner picks a tab (billing is often connected after
  // this component first renders).
  const [pickedInstallPlatform, setInstallPlatform] = useState<"web" | "mobile" | null>(null);
  const installPlatform = pickedInstallPlatform ?? (isAppOnlyBilling(bp) ? "mobile" : "web");

  // Step 5: Invite state
  const [inviteText, setInviteText] = useState("");
  const [inviteResult, setInviteResult] = useState<string | null>(null);

  const goTo = (step: AdminOnboardingStep) => {
    // The brand is named in step 1, after the program form's state was made: name the first
    // program after it ("Lumen Partner Program", join link /join/lumen) and land partners on the
    // site the owner entered, unless the owner already typed something else.
    if (step === "program" && !primaryProgram) {
      const brand = businessName.trim();
      const site = websiteUrl.trim();
      setProgramForm((prev) => ({
        ...prev,
        name:
          brand && prev.name === tp("defaultName") ? tp("defaultNameBrand", { brand }) : prev.name,
        destinationUrl:
          site && (prev.destinationUrl === "https://" || !prev.destinationUrl.trim())
            ? site
            : prev.destinationUrl,
      }));
    }
    void navigate({ search: { step } });
  };
  const keyName = businessName.trim() ? `betterrewards (${businessName.trim()})` : "betterrewards";
  const connectedBillingNames = readyBillingProviders(bp).map(
    (provider) => billingProviderInfo(provider).label,
  );
  const mobileOnlyBilling = isAppOnlyBilling(bp);
  const enabledPayoutChannels = API_PAYOUT_PROVIDERS.filter(
    (provider) => data.payoutProviders[provider].enabled,
  ).map((provider) => `${payoutChannel(provider).label} API`);
  const trackingStepDone = mobileOnlyBilling
    ? data.status.mobileEventsDone && data.status.attributionDone
    : data.status.installDone && data.status.attributionDone;

  const steps: OnboardingStepItem[] = [
    { key: "brand", label: t("steps.brand"), done: data.status.brandDone, required: true },
    {
      key: "billing",
      label: t("steps.billing"),
      done: data.status.billingDone,
      locked: !data.status.brandDone,
    },
    {
      key: "program",
      label: t("steps.program"),
      done: data.status.programDone,
      required: true,
      locked: !data.status.brandDone,
    },
    {
      key: "install",
      label: t("steps.install"),
      done: trackingStepDone,
      locked: !data.status.brandDone || !data.status.programDone,
    },
    {
      key: "payouts",
      label: t("steps.payouts"),
      done: data.status.payoutsDone,
      locked: !data.status.brandDone || !data.status.programDone,
    },
    {
      key: "launch",
      label: t("steps.launch"),
      done: Boolean(data.status.completedAt),
      locked: !data.status.brandDone || !data.status.programDone,
    },
  ];

  const joinUrl = primaryProgram ? `${data.appUrl}/join/${primaryProgram.slug}` : data.appUrl;

  const brandPreview = (
    <Card title={t("previewTitle")}>
      <div className="rounded-xl border bg-background p-4">
        <div className="flex items-center gap-2.5">
          {isDisplayableLogoUrl(logoUrl) ? (
            <BrandLogo src={logoUrl.trim()} className="size-9 rounded-lg object-contain" />
          ) : (
            <span className="flex size-9 items-center justify-center rounded-lg bg-foreground font-display text-lg text-background">
              {(businessName.trim() || t("previewNameFallback")).charAt(0).toUpperCase()}
            </span>
          )}
          <div className="min-w-0">
            <div className="truncate font-display text-lg leading-tight">
              {businessName.trim() || t("previewNameFallback")}
            </div>
            {websiteUrl ? (
              <div className="truncate text-xs text-muted-foreground">{websiteUrl}</div>
            ) : null}
          </div>
        </div>
        <p className="mt-3 text-xs whitespace-pre-wrap text-muted-foreground">
          {about.trim() || t("previewAboutFallback")}
        </p>
        <div className="mt-3 flex flex-wrap gap-1.5 border-t pt-3 text-[11px] text-muted-foreground">
          <span className="rounded-full border px-2 py-0.5">
            {payoutDay ? ts("payoutDayOption", { day: Number(payoutDay) }) : ts("payoutDayManual")}
          </span>
          <span className="rounded-full border px-2 py-0.5">
            {autoApprove ? t("previewAutoApprove") : t("previewManualApprove")}
          </span>
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">{t("previewDefaultsNote")}</p>
      </div>
    </Card>
  );

  const programPreview = (
    <Card title={t("previewProgramTitle")}>
      <div className="rounded-xl border bg-background p-4">
        <div className="font-display text-lg leading-tight">
          {programForm.name.trim() || "Partner Program"}
        </div>
        <p className="mt-2 text-sm font-semibold text-primary">
          {programForm.rateType === "percent"
            ? `${programForm.percent || "0"}%`
            : formatMoney(
                parseMajorUnits(programForm.flatAmount, programForm.flatCurrency) ?? 0,
                programForm.flatCurrency || "usd",
                locale,
              )}{" "}
          ·{" "}
          {programForm.durationKind === "first_payment"
            ? tp("firstPayment")
            : programForm.durationKind === "lifetime"
              ? tp("lifetime")
              : tp("monthsCount", { months: Number(programForm.months) })}
        </p>
        {programForm.description.trim() ? (
          <p className="mt-2 text-xs text-muted-foreground">{programForm.description}</p>
        ) : null}
        <dl className="mt-3 grid gap-1.5 border-t pt-3 text-xs">
          <div className="flex justify-between">
            <dt className="text-muted-foreground">{tp("holdDays")}</dt>
            <dd className="m-0 font-medium">{programForm.holdDays}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-muted-foreground">{tp("windowDays")}</dt>
            <dd className="m-0 font-medium">{programForm.windowDays}</dd>
          </div>
          {programForm.discount ? (
            <div className="flex justify-between">
              <dt className="text-muted-foreground">{tp("discount")}</dt>
              <dd className="m-0 font-medium">
                {describeDiscount(discountTerms(discountForm), locale === "zh" ? "zh" : "en")}
              </dd>
            </div>
          ) : null}
        </dl>
      </div>
    </Card>
  );

  const programTerms = () => ({
    name: programForm.name,
    destinationUrl: programForm.destinationUrl,
    description: programForm.description.trim() || null,
    promoNotes: programForm.promoNotes.trim() || null,
    rate:
      programForm.rateType === "percent"
        ? { type: "percent" as const, bps: Math.round(Number(programForm.percent) * 100) }
        : {
            type: "flat" as const,
            amount: parseMajorUnits(programForm.flatAmount, programForm.flatCurrency) ?? 0,
            currency: programForm.flatCurrency,
          },
    duration:
      programForm.durationKind === "fixed_months"
        ? { kind: "fixed_months" as const, months: Number(programForm.months) }
        : { kind: programForm.durationKind },
    holdDays: Number(programForm.holdDays),
    attributionWindowDays: Number(programForm.windowDays),
    attributionModel: programForm.attributionModel,
    webProductIds: programForm.eligible,
    storeProducts: programForm.storeProducts.map((row) => ({
      id: row.id,
      referralProductId: row.referralProductId,
    })),
  });

  const readiness: { key: string; label: string; done: boolean; step: AdminOnboardingStep }[] = [
    {
      key: "billing",
      label: data.status.billingDone
        ? t("launch.readiness.billing", { providers: connectedBillingNames.join(" · ") })
        : t("launch.readiness.billingMissing"),
      done: data.status.billingDone,
      step: "billing",
    },
    ...(mobileOnlyBilling
      ? [
          {
            key: "mobileEvents",
            label: t("launch.readiness.mobileEvents"),
            done: data.status.mobileEventsDone,
            step: "install" as const,
          },
          {
            key: "mobileAttribution",
            label: t("launch.readiness.mobileAttribution"),
            done: data.status.attributionDone,
            step: "install" as const,
          },
        ]
      : [
          {
            key: "install",
            label: t("launch.readiness.install"),
            done: data.status.installDone,
            step: "install" as const,
          },
          {
            key: "attribution",
            label: t("launch.readiness.attribution"),
            done: data.status.attributionDone,
            step: "install" as const,
          },
        ]),
  ];

  const billingCard = (provider: BillingProvider) => ({
    key: provider,
    icon: billingTracking(provider) === "web" ? CreditCard : Smartphone,
    title: t(`billing.providers.${BILLING_CARD_TEXT[provider]}.title`),
    subtitle: t(`billing.providers.${BILLING_CARD_TEXT[provider]}.subtitle`),
    done: bp[provider],
    docsUrl: billingProviderInfo(provider).docsUrl,
  });
  const billingProviderCards = BILLING_PROVIDER_PREFERENCE.map(billingCard);
  const isPrimaryBilling = (key: BillingProvider) =>
    billingForm === "both" ||
    (billingForm === "web" ? billingTracking(key) === "web" : billingTracking(key) !== "web");
  const orderedBillingCards = billingProviderCards.toSorted(
    (a, b) => Number(isPrimaryBilling(b.key)) - Number(isPrimaryBilling(a.key)),
  );
  const activeBillingCard = billingCard(billingProvider);

  return (
    <OnboardingFrame
      eyebrow={t("eyebrow")}
      steps={steps}
      currentStep={currentStep}
      onSelectStep={(key) => {
        const next = ADMIN_ONBOARDING_STEPS.find((item) => item === key);
        if (next) goTo(next);
      }}
      aside={
        currentStep === "brand"
          ? brandPreview
          : currentStep === "program"
            ? programPreview
            : undefined
      }
    >
      {currentStep === "brand" ? (
        <Card title={t("brand.title")}>
          <p className="mb-4 text-sm text-muted-foreground">{t("brand.description")}</p>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void run(
                () =>
                  updateSettingsFn({
                    data: {
                      businessName: businessName.trim(),
                      websiteUrl: websiteUrl.trim(),
                      logoUrl: logoUrl.trim() || null,
                      about: about.trim() || null,
                      partnerTerms: partnerTerms.trim() || null,
                      autoApprovePartners: autoApprove,
                      payoutMinimums: minimums,
                      payoutDay: payoutDay ? Number(payoutDay) : null,
                    },
                  }),
                tc("saved"),
              ).then((result) => {
                if (result?.ok) {
                  const trimmedSite = websiteUrl.trim();
                  if (!programForm.destinationUrl || programForm.destinationUrl === "https://") {
                    setField("destinationUrl", trimmedSite);
                  }
                  goTo("billing");
                }
              });
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={ts("businessName")} htmlFor="ob-name">
                <Input
                  id="ob-name"
                  required
                  maxLength={80}
                  placeholder="Acme Analytics"
                  value={businessName}
                  onChange={(event) => setBusinessName(event.target.value)}
                />
              </Field>
              <Field label={ts("websiteUrl")} htmlFor="ob-website">
                <Input
                  id="ob-website"
                  type="url"
                  maxLength={2048}
                  pattern="https://.+"
                  title={t("brand.httpsOnly")}
                  required
                  placeholder="https://acme.com"
                  value={websiteUrl}
                  onChange={(event) => setWebsiteUrl(event.target.value)}
                />
              </Field>
            </div>
            <Field label={ts("logo")} hint={ts("logoHint")} htmlFor="ob-logo">
              <BrandLogoField
                id="ob-logo"
                value={logoUrl}
                onChange={setLogoUrl}
                fallbackName={businessName.trim() || t("previewNameFallback")}
                httpsTitle={t("brand.httpsOnly")}
              />
            </Field>
            <Field label={ts("about")} hint={ts("aboutHint")} htmlFor="ob-about">
              <Textarea
                id="ob-about"
                rows={3}
                maxLength={2000}
                value={about}
                onChange={(event) => setAbout(event.target.value)}
              />
            </Field>
            <div className="grid gap-1">
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={autoApprove}
                  onChange={(event) => setAutoApprove(event.target.checked)}
                />
                {ts("autoApprove")}
              </label>
              <p className="pl-6 text-xs text-muted-foreground">{t("brand.autoApproveHint")}</p>
            </div>
            <details className="rounded-lg border p-3 text-sm">
              <summary className="cursor-pointer font-medium">
                {t("brand.advanced")}
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  {t("brand.advancedHint")}
                </span>
              </summary>
              <div className="mt-3 grid gap-4">
                <Field label={ts("payoutDay")} hint={ts("payoutDayHint")} htmlFor="ob-payout-day">
                  <select
                    id="ob-payout-day"
                    className={nativeSelectClass}
                    value={payoutDay}
                    onChange={(event) => setPayoutDay(event.target.value)}
                  >
                    <option value="">{ts("payoutDayManual")}</option>
                    {Array.from({ length: 28 }, (_, index) => index + 1).map((day) => (
                      <option key={day} value={day}>
                        {ts("payoutDayOption", { day })}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field
                  label={ts("payoutMinimums")}
                  hint={ts("payoutMinimumsHint")}
                  htmlFor="ob-minimums"
                >
                  <PayoutMinimumsField id="ob-minimums" value={minimums} onChange={setMinimums} />
                </Field>
                <Field label={ts("partnerTerms")} hint={ts("partnerTermsHint")} htmlFor="ob-terms">
                  <Textarea
                    id="ob-terms"
                    rows={4}
                    maxLength={20000}
                    value={partnerTerms}
                    onChange={(event) => setPartnerTerms(event.target.value)}
                  />
                </Field>
              </div>
            </details>
            <div className="flex items-center justify-between gap-2 pt-2">
              <span className="text-xs text-muted-foreground">{t("requiredNotice")}</span>
              <Button type="submit" disabled={pending}>
                {t("saveAndContinue")}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      {currentStep === "billing" ? (
        <Card
          title={t("billing.title")}
          actions={
            <span
              className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                data.status.billingDone
                  ? "border-chart-3/40 bg-chart-3/10 text-foreground"
                  : "text-muted-foreground"
              }`}
            >
              {connectedBillingNames.length > 0
                ? t("billing.connectedCount", { count: connectedBillingNames.length })
                : t("billing.noneConnected")}
            </span>
          }
        >
          <p className="mb-4 text-sm text-muted-foreground">{t("billing.description")}</p>

          <div className="mb-4 flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{t("billing.formLabel")}</span>
            {(
              [
                ["web", t("billing.formWeb")],
                ["mobile", t("billing.formMobile")],
                ["both", t("billing.formBoth")],
              ] as const
            ).map(([key, label]) => (
              <Button
                key={key}
                type="button"
                size="sm"
                aria-pressed={billingForm === key}
                variant={billingForm === key ? "default" : "outline"}
                onClick={() => pickBillingForm(key)}
              >
                {label}
              </Button>
            ))}
          </div>

          <div className="mb-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {orderedBillingCards.map((provider, index) => {
              const Icon = provider.icon;
              const selected = billingProvider === provider.key;
              const primary = isPrimaryBilling(provider.key);
              const previous = orderedBillingCards[index - 1];
              const firstSecondary = !primary && (!previous || isPrimaryBilling(previous.key));
              return (
                <Fragment key={provider.key}>
                  {firstSecondary ? (
                    <div className="col-span-full pt-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      {t("billing.otherWays")}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setBillingProvider(provider.key)}
                    className={`flex cursor-pointer flex-col gap-2 rounded-xl border p-3 text-left transition-colors hover:border-primary/50 ${
                      selected
                        ? "border-primary bg-secondary/40"
                        : primary
                          ? "bg-muted/25 hover:bg-muted/50"
                          : "opacity-60 hover:bg-muted/50 hover:opacity-100"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex size-8 items-center justify-center rounded-lg bg-background text-primary">
                        <Icon className="size-4" aria-hidden />
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                          provider.done
                            ? "border-chart-3/40 bg-chart-3/10 text-foreground"
                            : "text-muted-foreground"
                        }`}
                      >
                        {provider.done ? (
                          <Check className="size-3 text-chart-3" aria-hidden />
                        ) : null}
                        {provider.done ? t("billing.statusConnected") : t("billing.statusOptional")}
                      </span>
                    </div>
                    <div>
                      <div className="text-sm font-semibold">{provider.title}</div>
                      <div className="text-xs text-muted-foreground">{provider.subtitle}</div>
                    </div>
                  </button>
                </Fragment>
              );
            })}
          </div>

          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-t pt-4">
            <div className="text-sm font-semibold">{activeBillingCard.title}</div>
            <Button asChild variant="outline" size="sm">
              <a href={activeBillingCard.docsUrl} target="_blank" rel="noreferrer">
                {t("billing.guideLink")}
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            </Button>
          </div>

          {billingProvider === "stripe" ? (
            <>
              <StripeConnect
                data={{
                  connection: data.billing.stripe.connection,
                  webhookUrl: data.billing.stripe.webhookUrl,
                  appUrl: data.appUrl,
                  requiredEvents: data.billing.stripe.requiredEvents,
                  platforms: data.billing.stripe.platforms,
                }}
                keyName={keyName}
              />
              <div className="mt-3 rounded-lg border p-3">
                <div className="mb-1 text-sm font-medium">{t("stripe.stepCheck")}</div>
                <p className="mb-2 text-xs text-muted-foreground">{t("stripe.stepCheckHint")}</p>
                <ul className="m-0 mb-3 grid list-none gap-1.5 p-0 text-sm">
                  <li className="flex items-center justify-between">
                    <span className="text-xs">{tsc("statusKey")}</span>
                    <StatusBadge
                      state={data.billing.stripe.apiKeyConfigured ? "active" : "pending"}
                    />
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-xs">{tsc("statusSecret")}</span>
                    <StatusBadge
                      state={data.billing.stripe.webhookSecretConfigured ? "active" : "pending"}
                    />
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-xs">{t("stripe.statusKeyValid")}</span>
                    <StatusBadge
                      state={
                        data.billing.stripe.permissions?.keyValid === true ? "active" : "pending"
                      }
                    />
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-xs">{t("stripe.statusWebhook")}</span>
                    <StatusBadge state={bp.stripe ? "active" : "pending"} />
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-xs">{t("stripe.catalogLoaded")}</span>
                    <span className="font-mono text-xs font-medium">
                      {data.billing.stripe.catalog.length}
                    </span>
                  </li>
                </ul>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={pending || !data.billing.stripe.apiKeyConfigured}
                    onClick={() =>
                      void run(async () => {
                        if (data.billing.stripe.apiKeyConfigured) await checkStripeFn();
                      })
                    }
                  >
                    {t("stripe.recheck")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={pending || !data.billing.stripe.apiKeyConfigured}
                    onClick={() => void run(() => importCatalogFn(), tst("importCatalog"))}
                  >
                    {tst("importCatalog")}
                  </Button>
                </div>
                {data.billing.stripe.permissions ? (
                  <details className="mt-3 rounded-lg border bg-muted/30 p-3 text-xs">
                    <summary className="cursor-pointer text-muted-foreground">
                      {tst("permissions")} ·{" "}
                      {formatDateTime(data.billing.stripe.checkedAt, locale, timeZone)}
                    </summary>
                    <div className="mt-2 grid gap-1 sm:grid-cols-2">
                      {Object.entries(data.billing.stripe.permissions).map(([key, granted]) => (
                        <div key={key} className="flex items-center justify-between gap-2">
                          <code className="truncate">{key}</code>
                          <StatusBadge state={granted ? "active" : "failed"} />
                        </div>
                      ))}
                    </div>
                  </details>
                ) : null}
              </div>
            </>
          ) : billingProvider === "revenuecat" ? (
            <RevenueCatConnect config={data.billing.revenuecat} canEdit compact />
          ) : billingProvider === "paddle" ||
            billingProvider === "polar" ||
            billingProvider === "creem" ||
            billingProvider === "dodo" ? (
            <WebBillingConnect
              provider={billingProvider}
              config={data.billing[billingProvider]}
              canEdit
              compact
            />
          ) : billingProvider === "app_store" ? (
            <AppStoreConnect config={data.billing.app_store} canEdit compact />
          ) : (
            <GooglePlayConnect config={data.billing.google_play} canEdit compact />
          )}

          {!data.status.billingDone ? (
            <p className="mt-4 flex items-start gap-2 rounded-lg border border-chart-2/50 bg-chart-2/10 p-3 text-xs">
              <AlertTriangle className="mt-0.5 size-4 flex-none" aria-hidden />
              {t("billing.skipWarning")}
            </p>
          ) : null}

          <div className="mt-4 flex items-center justify-between gap-2 border-t pt-4">
            <Button type="button" variant="outline" onClick={() => goTo("brand")}>
              {t("back")}
            </Button>
            {data.status.billingDone ? (
              <Button type="button" onClick={() => goTo("program")}>
                {t("continue")}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            ) : (
              <Button type="button" variant="outline" onClick={() => goTo("program")}>
                {t("skipForNow")}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            )}
          </div>
        </Card>
      ) : null}

      {currentStep === "program" ? (
        <Card title={t("program.title")}>
          <p className="mb-4 text-sm text-muted-foreground">{t("program.description")}</p>
          {primaryProgram ? (
            <div className="mb-4 rounded-xl border border-chart-3/40 bg-chart-3/10 p-4 text-sm">
              <div className="flex items-center gap-2 font-semibold">
                <Check className="size-4 text-chart-3" aria-hidden />
                {t("program.alreadyCreated", { name: primaryProgram.name })}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{joinUrl}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t("program.editHint")}</p>
            </div>
          ) : null}
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (primaryProgram) {
                void run(async () => {
                  await updateProgramFn({
                    data: {
                      id: primaryProgram.id,
                      ...programTerms(),
                      endsAt: primaryProgram.endsAt,
                    },
                  });
                  return true;
                }, tc("saved")).then((saved) => {
                  if (saved) goTo("install");
                });
                return;
              }
              void run(
                () =>
                  createProgramFn({
                    data: {
                      ...programTerms(),
                      ...(programForm.slug.trim() ? { slug: programForm.slug.trim() } : {}),
                      endsAt: null,
                      discount: programForm.discount
                        ? (() => {
                            const terms = discountTerms(discountForm);
                            return {
                              bps: Math.round(terms.percentOff * 100),
                              duration: terms.duration,
                              months: terms.months,
                            };
                          })()
                        : null,
                    },
                  }),
                tc("createdToast"),
              ).then((createdId) => {
                if (createdId) goTo("install");
              });
            }}
          >
            <div>
              <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Sparkles className="size-3.5" aria-hidden />
                {t("program.templatesTitle")}
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                {PROGRAM_TEMPLATES.map((tpl) => {
                  const selected = matchesTemplate(programForm, tpl);
                  return (
                    <button
                      key={tpl.key}
                      type="button"
                      aria-pressed={selected}
                      onClick={() =>
                        setProgramForm((prev) => ({ ...prev, ...templateFields(tpl) }))
                      }
                      className={`cursor-pointer rounded-xl border p-3 text-left transition-colors hover:border-primary/50 ${
                        selected
                          ? "border-primary bg-secondary/40"
                          : "bg-muted/30 hover:bg-muted/60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 text-xs font-semibold">
                        {t(`program.templates.${tpl.key}.title`)}
                        {selected ? (
                          <Check
                            className="size-3.5 text-primary"
                            aria-label={t("program.templateSelected")}
                          />
                        ) : null}
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {t(`program.templates.${tpl.key}.hint`)}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={tc("name")}>
                <Input
                  required
                  value={programForm.name}
                  onChange={(event) => setField("name", event.target.value)}
                />
              </Field>
              {primaryProgram ? null : (
                <Field
                  label={tp("slug")}
                  hint={`${tp("slugHint")} /join/${programForm.slug.trim() || "…"}`}
                >
                  <Input
                    maxLength={63}
                    pattern="[a-zA-Z0-9][a-zA-Z0-9\-]*"
                    placeholder="partner-program"
                    value={programForm.slug}
                    onChange={(event) => setField("slug", event.target.value)}
                  />
                </Field>
              )}
              <Field label={tp("destinationUrl")}>
                <Input
                  required
                  type="url"
                  value={programForm.destinationUrl}
                  onChange={(event) => setField("destinationUrl", event.target.value)}
                />
              </Field>
              <Field label={tp("rate")}>
                <select
                  className={nativeSelectClass}
                  value={programForm.rateType}
                  onChange={(event) =>
                    setField("rateType", event.target.value === "flat" ? "flat" : "percent")
                  }
                >
                  <option value="percent">{tp("percent")}</option>
                  <option value="flat">{tp("flat")}</option>
                </select>
              </Field>
              {programForm.rateType === "percent" ? (
                <Field label={tp("percentValue")}>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    required
                    value={programForm.percent}
                    onChange={(event) => setField("percent", event.target.value)}
                  />
                </Field>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <Field label={tp("flatAmount")}>
                    <Input
                      inputMode="decimal"
                      pattern="[0-9]+(\.[0-9]+)?"
                      placeholder="50.00"
                      required
                      value={programForm.flatAmount}
                      onChange={(event) => setField("flatAmount", event.target.value)}
                    />
                  </Field>
                  <Field label={tc("currency")}>
                    <Input
                      maxLength={3}
                      required
                      value={programForm.flatCurrency}
                      onChange={(event) =>
                        setField("flatCurrency", event.target.value.toLowerCase())
                      }
                    />
                  </Field>
                </div>
              )}
              <Field label={tp("duration")}>
                <select
                  className={nativeSelectClass}
                  value={programForm.durationKind}
                  onChange={(event) =>
                    setField(
                      "durationKind",
                      event.target.value === "lifetime"
                        ? "lifetime"
                        : event.target.value === "fixed_months"
                          ? "fixed_months"
                          : "first_payment",
                    )
                  }
                >
                  <option value="first_payment">{tp("firstPayment")}</option>
                  <option value="fixed_months">{tp("fixedMonths")}</option>
                  <option value="lifetime">{tp("lifetime")}</option>
                </select>
              </Field>
              {programForm.durationKind === "fixed_months" ? (
                <Field label={tp("months")}>
                  <Input
                    type="number"
                    min={1}
                    max={120}
                    required
                    value={programForm.months}
                    onChange={(event) => setField("months", event.target.value)}
                  />
                </Field>
              ) : (
                <div className="hidden sm:block" aria-hidden />
              )}

              <div className="sm:col-span-2">
                <ProgramProductsField
                  webCatalog={data.webCatalog}
                  storeCatalog={data.storeCatalog}
                  stores={data.stores}
                  eligible={programForm.eligible}
                  onEligible={(eligible) => setField("eligible", eligible)}
                  webLocked={Boolean(primaryProgram?.couponId)}
                  selection={programForm.storeProducts}
                  onSelection={(rows) => setField("storeProducts", rows)}
                />
              </div>

              {primaryProgram ? null : (
                <div className="grid gap-3 rounded-xl border border-primary/25 bg-primary/[0.04] p-4 sm:col-span-2">
                  <div className="grid gap-1">
                    <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                      <input
                        type="checkbox"
                        checked={programForm.discount}
                        onChange={(event) => setField("discount", event.target.checked)}
                      />
                      {tp("discount")}
                    </label>
                    <p className="text-xs text-muted-foreground">{tp("discountHint")}</p>
                    {data.promotionCodesAvailable ? null : data.stores.app_store ||
                      data.stores.google_play ? (
                      <p className="text-xs text-muted-foreground">{tp("discountWithoutStripe")}</p>
                    ) : (
                      // Nothing connected can give a discount (RevenueCat only reports purchases):
                      // say so, rather than promise one partners would then advertise.
                      <p className="rounded-md border border-chart-2/50 bg-chart-2/10 p-2 text-xs">
                        {tp("discountNoSource")}
                      </p>
                    )}
                  </div>
                  {programForm.discount ? (
                    <>
                      <DiscountFields
                        form={discountForm}
                        periods={programPeriods}
                        onChange={(next) =>
                          setProgramForm((prev) => ({
                            ...prev,
                            discountPercent: next.percent,
                            discountMonths: next.months,
                          }))
                        }
                      />
                      <p className="text-xs text-muted-foreground">{tp("productsLockHint")}</p>
                      <DiscountPreview
                        form={discountForm}
                        webCatalog={data.webCatalog}
                        eligible={programForm.eligible}
                        storeCatalog={data.storeCatalog}
                        selection={programForm.storeProducts}
                      />
                    </>
                  ) : null}
                </div>
              )}

              {/* Sensible defaults most owners never touch; kept out of the way. */}
              <details className="rounded-md border p-3 sm:col-span-2">
                <summary className="cursor-pointer text-sm font-medium">
                  {tp("advancedTerms")}
                  <span className="ml-2 font-normal text-muted-foreground">
                    {tp("advancedSummary", {
                      hold: programForm.holdDays || "0",
                      window: programForm.windowDays || "0",
                      model: programForm.attributionModel,
                    })}
                  </span>
                </summary>
                <div className="mt-3 grid gap-4 sm:grid-cols-2">
                  <Field label={tp("holdDays")}>
                    <Input
                      type="number"
                      min={0}
                      max={365}
                      required
                      value={programForm.holdDays}
                      onChange={(event) => setField("holdDays", event.target.value)}
                    />
                  </Field>
                  <Field label={tp("windowDays")} hint={tp("windowDaysHint")}>
                    <Input
                      type="number"
                      min={1}
                      max={365}
                      required
                      value={programForm.windowDays}
                      onChange={(event) => setField("windowDays", event.target.value)}
                    />
                  </Field>
                  <Field label={tp("attributionModel")} hint={tp("attributionModelHint")}>
                    <select
                      className={nativeSelectClass}
                      value={programForm.attributionModel}
                      onChange={(event) =>
                        setField(
                          "attributionModel",
                          event.target.value === "first_click" ? "first_click" : "last_click",
                        )
                      }
                    >
                      <option value="last_click">{tp("lastClick")}</option>
                      <option value="first_click">{tp("firstClick")}</option>
                    </select>
                  </Field>
                </div>
              </details>
            </div>

            <Field label={tp("description")} hint={tp("descriptionHint")}>
              <Textarea
                rows={2}
                maxLength={2000}
                value={programForm.description}
                onChange={(event) => setField("description", event.target.value)}
              />
            </Field>

            <div className="flex items-center justify-between gap-2 border-t pt-4">
              <Button type="button" variant="outline" onClick={() => goTo("billing")}>
                {t("back")}
              </Button>
              <div className="flex items-center gap-3">
                <span className="text-xs text-muted-foreground">{t("requiredNotice")}</span>
                <Button type="submit" disabled={pending}>
                  {primaryProgram ? t("program.saveAndContinue") : t("program.createAndContinue")}
                  <ArrowRight className="size-4" aria-hidden />
                </Button>
              </div>
            </div>
          </form>
        </Card>
      ) : null}

      {currentStep === "install" ? (
        <Card
          title={t("install.title")}
          actions={<StatusBadge state={trackingStepDone ? "verified" : "pending"} />}
        >
          <p className="mb-4 text-sm text-muted-foreground">{t("install.description")}</p>
          <div className="mb-4 flex flex-wrap gap-2">
            {(
              [
                ["web", t("install.tabWeb")],
                ["mobile", t("install.tabMobile")],
              ] as const
            ).map(([key, label]) => (
              <Button
                key={key}
                type="button"
                size="sm"
                variant={installPlatform === key ? "default" : "outline"}
                onClick={() => setInstallPlatform(key)}
              >
                {label}
              </Button>
            ))}
          </div>

          {installPlatform === "web" ? (
            <>
              <InstallGuide data={data.install} framed={false} />
              <details className="mt-3 rounded-lg border p-3 text-sm">
                <summary className="cursor-pointer font-medium">
                  {t("install.advancedLinks")}
                </summary>
                <div className="mt-3">
                  <LinkSettings data={data.links} />
                </div>
              </details>
            </>
          ) : (
            <div className="grid min-w-0 gap-3">
              <p className="m-0 text-xs text-muted-foreground">{t("install.mobileIntro")}</p>

              <div className="rounded-lg border p-3">
                <div className="mb-2 text-sm font-medium">{t("install.mobileStep1")}</div>
                <CodeBlock
                  code={`npx expo install @betterrewards/expo expo-secure-store

// app.config.ts → plugins
["@betterrewards/expo", { instanceUrl: "${data.appUrl}" }]`}
                />
              </div>

              <div className="rounded-lg border p-3">
                <div className="mb-2 text-sm font-medium">{t("install.mobileStep2")}</div>
                <CodeBlock
                  code={`// app/_layout.tsx
import { Linking } from "react-native";
import * as SecureStore from "expo-secure-store";
${bp.revenuecat ? 'import Purchases from "react-native-purchases";\n' : ""}import { BetterRewardsProvider } from "@betterrewards/expo";

export default function RootLayout() {
  return (
    <BetterRewardsProvider linking={Linking} storage={SecureStore}${bp.revenuecat ? " revenueCat={Purchases}" : ""}>
      <Stack />
    </BetterRewardsProvider>
  );
}`}
                />
              </div>

              <div className="rounded-lg border p-3">
                <div className="mb-2 text-sm font-medium">{t("install.mobileStep3")}</div>
                <p className="mb-2 mt-0 text-xs text-muted-foreground">
                  {t("install.mobileStep3Hint")}
                </p>
                <CodeBlock
                  code={`// components/Paywall.tsx: a "partner code" box on your paywall
import { useBetterRewards } from "@betterrewards/expo";

const { applyCode } = useBetterRewards();
// userId = the id your app gives the store${bp.revenuecat ? " (RevenueCat appUserID)" : " (appAccountToken / obfuscatedAccountId)"}
const result = await applyCode(code, { userId });`}
                />
              </div>

              <div className="rounded-lg border p-3">
                <div className="mb-1 flex items-center justify-between gap-2 text-sm font-medium">
                  {t("install.mobileStep4")}
                  <StatusBadge
                    state={
                      data.status.mobileEventsDone && data.status.attributionDone
                        ? "verified"
                        : "pending"
                    }
                  />
                </div>
                <p className="mb-2 mt-0 text-xs text-muted-foreground">
                  {t("install.mobileStep4Hint")}
                </p>
                <div className="mb-3">
                  <CodeBlock code={data.install.checkCode} />
                </div>
                <ul className="m-0 grid list-none gap-1 p-0 text-xs">
                  <li className="flex items-center gap-1.5">
                    {data.status.mobileEventsDone ? (
                      <Check className="size-3.5 text-chart-3" aria-hidden />
                    ) : (
                      <Circle className="size-3.5 text-muted-foreground" aria-hidden />
                    )}
                    {t("launch.readiness.mobileEvents")}
                  </li>
                  <li className="flex items-center gap-1.5">
                    {data.status.attributionDone ? (
                      <Check className="size-3.5 text-chart-3" aria-hidden />
                    ) : (
                      <Circle className="size-3.5 text-muted-foreground" aria-hidden />
                    )}
                    {t("launch.readiness.mobileAttribution")}
                  </li>
                </ul>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="mt-3"
                  onClick={() => void router.invalidate()}
                >
                  {t("install.recheck")}
                </Button>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button asChild size="sm" variant="outline">
                  <a href={DOCS.expoGuide} target="_blank" rel="noreferrer">
                    {t("install.mobileDocsCta")}
                    <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                </Button>
                <Button asChild size="sm" variant="ghost">
                  <a href={DOCS.iosGuide} target="_blank" rel="noreferrer">
                    iOS (Swift)
                    <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                </Button>
                <Button asChild size="sm" variant="ghost">
                  <a href={DOCS.androidGuide} target="_blank" rel="noreferrer">
                    Android (Kotlin)
                    <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                </Button>
                <Button asChild size="sm" variant="ghost">
                  <a href={DOCS.revenueCatGuide} target="_blank" rel="noreferrer">
                    RevenueCat
                    <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                </Button>
                <Button asChild size="sm" variant="ghost">
                  <a href={DOCS.appStoreGuide} target="_blank" rel="noreferrer">
                    iOS StoreKit 2
                    <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                </Button>
                <Button asChild size="sm" variant="ghost">
                  <a href={DOCS.googlePlayGuide} target="_blank" rel="noreferrer">
                    Google Play Billing
                    <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                </Button>
              </div>
            </div>
          )}

          <div className="mt-4 flex items-center justify-between gap-2 border-t pt-4">
            <Button type="button" variant="outline" onClick={() => goTo("program")}>
              {t("back")}
            </Button>
            {trackingStepDone ? (
              <Button type="button" onClick={() => goTo("payouts")}>
                {t("continue")}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            ) : (
              <Button type="button" variant="outline" onClick={() => goTo("payouts")}>
                {t("skipForNow")}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            )}
          </div>
        </Card>
      ) : null}

      {currentStep === "payouts" ? (
        <div className="grid gap-4">
          <Card
            title={t("payouts.title")}
            actions={<StatusBadge state={data.status.payoutsDone ? "active" : "pending"} />}
          >
            <p className="text-sm text-muted-foreground">{t("payouts.description")}</p>
            <div className="mt-4 rounded-xl border border-chart-3/40 bg-chart-3/10 p-4">
              <div className="text-sm font-semibold">{t("payouts.manualTitle")}</div>
              <p className="mt-1 text-sm text-muted-foreground">{t("payouts.manualBody")}</p>
            </div>
          </Card>
          <details className="rounded-[20px] border bg-card p-5">
            <summary className="cursor-pointer">
              <span className="font-display text-xl leading-tight">
                {t("payouts.automateTitle")}
              </span>
              <span className="mt-1 block text-sm font-normal text-muted-foreground">
                {t("payouts.automateHint")}
              </span>
            </summary>
            <div className="mt-4">
              <PayoutChannelsPanel providers={data.payoutProviders} isOwner />
            </div>
          </details>
          <div className="flex items-center justify-between gap-2 border-t pt-4">
            <Button type="button" variant="outline" onClick={() => goTo("install")}>
              {t("back")}
            </Button>
            {data.status.payoutsDone ? (
              <Button type="button" onClick={() => goTo("launch")}>
                {t("continue")}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            ) : (
              <Button type="button" onClick={() => goTo("launch")}>
                {t("payouts.skipManual")}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            )}
          </div>
        </div>
      ) : null}

      {currentStep === "launch" ? (
        <Card title={t("launch.title")}>
          <p className="mb-4 text-sm text-muted-foreground">{t("launch.description")}</p>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
            <div
              className={`rounded-xl border p-4 ${
                data.status.launchReady
                  ? "border-chart-3/40 bg-chart-3/10"
                  : "border-chart-2/50 bg-chart-2/10"
              }`}
            >
              <div className="mb-2 text-sm font-semibold">{t("launch.readinessTitle")}</div>
              <ul className="m-0 grid grid-cols-[minmax(0,1fr)] list-none gap-1.5 p-0 text-sm">
                {readiness.map((item) => (
                  <li key={item.key} className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2">
                      {item.done ? (
                        <Check className="size-4 flex-none text-chart-3" aria-hidden />
                      ) : (
                        <Circle className="size-4 flex-none text-muted-foreground" aria-hidden />
                      )}
                      <span className="min-w-0">{item.label}</span>
                    </span>
                    {!item.done ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="flex-none"
                        onClick={() => goTo(item.step)}
                      >
                        {t("launch.fix")}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted-foreground">
                {data.status.launchReady ? t("launch.allReady") : t("launch.notReady")}
              </p>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs">
                <span className="text-muted-foreground">
                  {t("launch.payoutChannelsLabel")}:{" "}
                  <strong className="font-medium text-foreground">
                    {enabledPayoutChannels.length > 0
                      ? enabledPayoutChannels.join(" + ")
                      : t("launch.payoutChannelsManual")}
                  </strong>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() => goTo("payouts")}
                >
                  {t("launch.configurePayouts")}
                </Button>
              </div>
            </div>

            <div className="rounded-xl border bg-muted/25 p-4">
              <div className="mb-2 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                {t("launch.shareHeading")}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <CopyField value={joinUrl} />
                </div>
                <Button asChild size="sm" variant="outline">
                  <a href={joinUrl} target="_blank" rel="noreferrer">
                    {tp("previewJoin")}
                    <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                </Button>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {t("launch.directoryHint", { url: data.appUrl })}
              </p>
            </div>

            {primaryProgram ? (
              <form
                className="grid gap-3 rounded-xl border p-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(() =>
                    invitePartnersFn({
                      data: { programId: primaryProgram.id, text: inviteText },
                    }),
                  ).then((result) => {
                    if (!result) return;
                    setInviteResult(
                      tpt("inviteResult", {
                        invited: result.invited,
                        members: result.alreadyMembers,
                        invalid: result.invalid.length,
                      }),
                    );
                    setInviteText(result.invalid.join("\n"));
                  });
                }}
              >
                <Field
                  label={t("launch.inviteHeading")}
                  hint={tpt("inviteHint")}
                  htmlFor="ob-invite"
                >
                  <Textarea
                    id="ob-invite"
                    rows={3}
                    placeholder={"Ada Lovelace, ada@example.com\ngrace@example.com"}
                    value={inviteText}
                    onChange={(event) => setInviteText(event.target.value)}
                  />
                </Field>
                {inviteResult ? (
                  <p role="status" className="text-xs font-medium">
                    {inviteResult}
                  </p>
                ) : null}
                <div>
                  <Button
                    type="submit"
                    size="sm"
                    variant="outline"
                    disabled={pending || !inviteText.trim()}
                  >
                    {tpt("sendInvites")}
                  </Button>
                </div>
              </form>
            ) : null}

            {data.network ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-secondary/50 p-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-sm font-semibold">
                    <Globe className="size-4" aria-hidden />
                    {t("launch.networkTitle")}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t("launch.networkHint", { url: data.network.networkUrl })}
                  </p>
                </div>
                <Button asChild size="sm" variant="outline">
                  <a href="/api/network/oauth/start">{t("launch.networkCta")}</a>
                </Button>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
              <Button type="button" variant="outline" onClick={() => goTo("payouts")}>
                {t("back")}
              </Button>
              <Button
                type="button"
                variant={data.status.launchReady ? "default" : "outline"}
                disabled={pending}
                onClick={() =>
                  void run(() => completeAdminOnboardingFn()).then((result) => {
                    if (result?.ok) void router.navigate({ to: "/admin" });
                  })
                }
              >
                {data.status.launchReady ? t("launch.finish") : t("launch.finishAnyway")}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            </div>
          </div>
        </Card>
      ) : null}
    </OnboardingFrame>
  );
}
