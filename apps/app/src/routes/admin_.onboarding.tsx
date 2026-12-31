import { formatMinorUnits, parseMajorUnits } from "@betterrewards/core";
import type { BillingProvider } from "../lib/provider-ids";
import { createFileRoute, Link, redirect, useNavigate, useRouter } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Circle,
  CreditCard,
  ExternalLink,
  Smartphone,
  Sparkles,
} from "lucide-react";
import { Fragment, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { AppStoreConnect } from "~/components/app-store-connect";
import { BrandLogo, useHostingEnv } from "~/components/brand";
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
import { PayoutMinimumsField } from "~/components/payout-minimums-field";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { DOCS } from "~/lib/docs";
import { joinPageUrl, slugify, withHttps } from "~/lib/links";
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
import { ABOUT_MAX, TAGLINE_MAX } from "~/lib/product-page";
import { richTextSummary } from "~/lib/rich-text";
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
      .enum([...ADMIN_ONBOARDING_STEPS, "stripe", "billing", "sales", "payouts"])
      .optional()
      // Names of earlier steps, still in links people saved.
      .transform((value): AdminOnboardingStep | undefined =>
        value === "stripe" || value === "billing" || value === "sales"
          ? "connect"
          : value === "payouts"
            ? "launch"
            : value,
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
  waffo: "waffo",
  app_store: "apple",
  google_play: "googlePlay",
  revenuecat: "revenueCat",
} as const satisfies Record<BillingProvider, string>;

type StepStatus = {
  brandDone: boolean;
  billingProviders: Record<BillingProvider, boolean>;
  billingDone: boolean;
  billingLive: boolean;
  programDone: boolean;
  installDone: boolean;
  attributionDone: boolean;
  mobileEventsDone: boolean;
};

/** Clicks reach the site, and payments carry them. */
function isTrackingDone(status: StepStatus): boolean {
  return (
    status.attributionDone &&
    (isAppOnlyBilling(status.billingProviders) ? status.mobileEventsDone : status.installDone)
  );
}

/** Resumes at the first unfinished step, in the order the stepper shows. */
function defaultStep(status: StepStatus): AdminOnboardingStep {
  if (!status.brandDone) return "brand";
  if (!status.billingDone) return "connect";
  if (!status.programDone) return "program";
  return isTrackingDone(status) ? "launch" : "install";
}

function clampStep(requested: AdminOnboardingStep | undefined, status: StepStatus) {
  const step = requested ?? defaultStep(status);
  // The brand and a program cannot be bypassed; connecting payments can wait.
  if (!status.brandDone) return "brand";
  if (!status.programDone && (step === "install" || step === "launch")) return "program";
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
  const hosting = useHostingEnv();
  const tp = useTranslations("programs");
  const tpp = useTranslations("productPage");
  const tst = useTranslations("stripe");
  const tsc = useTranslations("stripeConnect");
  const tpt = useTranslations("partners");
  const tc = useTranslations("common");
  const tn = useTranslations("nav");
  const { viewer } = Route.useRouteContext();
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const router = useRouter();
  const navigate = useNavigate({ from: Route.fullPath });
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const { run, pending } = useAction();

  const currentStep = clampStep(search.step, data.status);
  const primaryProgram = data.activePrograms[0] ?? null;

  // The name and website come first (whoever runs the instance may have filled them in); the logo,
  // description and contact address wait until partners are about to see them, at launch.
  const [businessName, setBusinessName] = useState(data.settings?.businessName ?? "");
  const [websiteUrl, setWebsiteUrl] = useState(data.settings?.websiteUrl ?? "");
  const [logoUrl, setLogoUrl] = useState(data.settings?.logoUrl ?? "");
  const profileForm = useRef<HTMLFormElement>(null);
  // Offered, not decided for them: the owner sees the address partners will see.
  const [contactEmail, setContactEmail] = useState(data.settings?.contactEmail ?? data.ownerEmail);
  const [tagline, setTagline] = useState(data.settings?.tagline ?? "");
  const [about, setAbout] = useState(data.settings?.about ?? "");
  const [partnerTerms, setPartnerTerms] = useState(data.settings?.partnerTerms ?? "");
  const [autoApprove, setAutoApprove] = useState(data.settings?.autoApprovePartners ?? false);
  const [payoutDay, setPayoutDay] = useState(String(data.settings?.payoutDay ?? "1"));
  const savedMinimums = data.settings?.payoutMinimums ?? {};
  const [minimums, setMinimums] = useState<Record<string, number>>(
    Object.keys(savedMinimums).length > 0 ? savedMinimums : { usd: 2500 },
  );

  // The first program, prefilled from the existing one so its terms stay editable.
  const firstTemplate = PROGRAM_TEMPLATES[0];
  const defaultProgramName = (brand: string) =>
    brand.trim() ? tp("defaultNameBrand", { brand: brand.trim() }) : tp("defaultName");
  // What the program form was last filled with from the brand step: replaced when that changes,
  // unless the owner typed something else.
  const [filled, setFilled] = useState({
    name: defaultProgramName(data.settings?.businessName ?? ""),
    destinationUrl: data.settings?.websiteUrl ?? "https://",
  });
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
          discount: Boolean(primaryProgram.discountBps),
          discountPercent: primaryProgram.discountBps
            ? String(primaryProgram.discountBps / 100)
            : "10",
          discountMonths:
            primaryProgram.couponDuration === "repeating" && primaryProgram.couponDurationMonths
              ? String(Math.min(primaryProgram.couponDurationMonths, 12))
              : "1",
          eligible: primaryProgram.webProductIds,
          storeProducts: primaryProgram.storeProducts,
        }
      : {
          name: defaultProgramName(data.settings?.businessName ?? ""),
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

  // The payment provider whose form is open.
  const bp = data.status.billingProviders;
  const [billingProvider, setBillingProvider] = useState<BillingProvider>(() =>
    primaryBillingProvider(bp),
  );

  // How customers pay: which providers are primary. Defaults follow what is already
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

  // The tracking guide shown (web or mobile).
  // Follows what is connected until the owner picks a tab (billing is often connected after
  // this component first renders).
  const [pickedInstallPlatform, setInstallPlatform] = useState<"web" | "mobile" | null>(null);
  const installPlatform =
    pickedInstallPlatform ??
    (isAppOnlyBilling(bp) || (!data.status.billingDone && billingForm === "mobile")
      ? "mobile"
      : "web");

  const [inviteText, setInviteText] = useState("");
  const [inviteResult, setInviteResult] = useState<string | null>(null);

  const goTo = (step: AdminOnboardingStep) => {
    // The brand is named in the first step, after the program form's state was made: name the first
    // program after it ("Lumen Partner Program", join link /join/lumen) and land partners on the
    // site the owner entered, unless the owner already typed something else.
    if (step === "program" && !primaryProgram) {
      const next = {
        name: defaultProgramName(businessName),
        destinationUrl: withHttps(websiteUrl) || "https://",
      };
      setProgramForm((prev) => ({
        ...prev,
        name: prev.name === filled.name || !prev.name.trim() ? next.name : prev.name,
        destinationUrl:
          prev.destinationUrl === filled.destinationUrl || !prev.destinationUrl.trim()
            ? next.destinationUrl
            : prev.destinationUrl,
      }));
      setFilled(next);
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
  const trackingDone = isTrackingDone(data.status);

  const steps: OnboardingStepItem[] = [
    { key: "brand", label: t("steps.brand"), done: data.status.brandDone, required: true },
    {
      key: "connect",
      label: t("steps.connect"),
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
      done: trackingDone,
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
            <span className="flex size-9 items-center justify-center rounded-lg bg-foreground type-section text-background">
              {(businessName.trim() || t("previewNameFallback")).charAt(0).toUpperCase()}
            </span>
          )}
          <div className="min-w-0">
            <div className="truncate type-section">
              {businessName.trim() || t("previewNameFallback")}
            </div>
            {websiteUrl ? (
              <div className="truncate text-xs text-muted-foreground">{websiteUrl}</div>
            ) : null}
          </div>
        </div>
        <p className="mt-3 text-xs whitespace-pre-wrap text-muted-foreground">
          {tagline.trim() || richTextSummary(about) || t("previewAboutFallback")}
        </p>
        <div className="mt-3 flex flex-wrap gap-1.5 border-t pt-3 text-xs text-muted-foreground">
          <span className="rounded-sm border px-2 py-0.5">
            {payoutDay ? ts("payoutDayOption", { day: Number(payoutDay) }) : ts("payoutDayManual")}
          </span>
          <span className="rounded-sm border px-2 py-0.5">
            {autoApprove ? t("previewAutoApprove") : t("previewManualApprove")}
          </span>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{t("previewDefaultsNote")}</p>
      </div>
    </Card>
  );

  const programPreview = (
    <Card title={t("previewProgramTitle")}>
      <div className="rounded-xl border bg-background p-4">
        <div className="type-section">{programForm.name.trim() || "Partner Program"}</div>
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

  const savePolicySettings = () =>
    updateSettingsFn({
      data: {
        partnerTerms: partnerTerms.trim() || null,
        autoApprovePartners: autoApprove,
        payoutMinimums: minimums,
        payoutDay: payoutDay ? Number(payoutDay) : null,
      },
    });

  /** What partners see of the product. The browser checks the fields first. */
  const profileValid = () => profileForm.current?.reportValidity() ?? true;
  const saveProfile = () =>
    updateSettingsFn({
      data: {
        logoUrl: logoUrl.trim() || null,
        tagline: tagline.trim() || null,
        about: about.trim() || null,
        contactEmail: contactEmail.trim() || null,
      },
    });

  const programDiscount = () => {
    if (!programForm.discount) return null;
    const terms = discountTerms(discountForm);
    return {
      bps: Math.round(terms.percentOff * 100),
      duration: terms.duration,
      months: terms.months,
    };
  };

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
      createOffer: row.createOffer,
    })),
  });

  const readiness: { key: string; label: string; done: boolean; step: AdminOnboardingStep }[] = [
    {
      key: "billing",
      label: data.status.billingDone
        ? t("launch.readiness.billing", { providers: connectedBillingNames.join(" · ") })
        : t("launch.readiness.billingMissing"),
      done: data.status.billingDone,
      step: "connect",
    },
    ...(data.status.billingDone
      ? [
          {
            key: "live",
            label: t("launch.readiness.live"),
            done: data.status.billingLive,
            step: "connect" as const,
          },
        ]
      : []),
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

  /** Products and discounts come from the payment provider: nothing to set before one is there. */
  const paymentsConnected = Object.values(data.status.billingConnected).some(Boolean);

  /** Something connected can give customers a discount (RevenueCat only reports purchases). */
  const discountSource =
    data.promotionCodesAvailable || data.stores.app_store || data.stores.google_play;

  /** Real sales are counted from end to end, not only test ones. */
  const live = data.status.launchReady && data.status.billingLive;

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
  // The form picker already said where customers pay; the other ways are one click away
  // under "Both", not a greyed-out row.
  const visibleBillingCards =
    billingForm === "both"
      ? orderedBillingCards
      : orderedBillingCards.filter((card) => isPrimaryBilling(card.key));
  const activeBillingCard = billingCard(billingProvider);

  return (
    <OnboardingFrame
      eyebrow={t("eyebrow")}
      viewer={viewer}
      accountDetail={tn("roles.ownerAccount")}
      steps={steps}
      currentStep={currentStep}
      onSelectStep={(key) => {
        const next = ADMIN_ONBOARDING_STEPS.find((item) => item === key);
        if (next) goTo(next);
      }}
      aside={
        currentStep === "brand" || currentStep === "launch"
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
            className="grid grid-cols-[minmax(0,1fr)] gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void run(
                () =>
                  updateSettingsFn({
                    data: {
                      businessName: businessName.trim(),
                      websiteUrl: withHttps(websiteUrl),
                    },
                  }),
                tc("saved"),
              ).then((result) => {
                if (result?.ok) {
                  setWebsiteUrl(withHttps(websiteUrl));
                  goTo("connect");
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
                  inputMode="url"
                  autoComplete="url"
                  maxLength={2048}
                  // The scheme may be left out: it is added when saving.
                  pattern="\s*(https://)?[^\s:\/]+\.[^\s]+"
                  title={t("brand.httpsOnly")}
                  required
                  placeholder="https://acme.com"
                  value={websiteUrl}
                  onChange={(event) => setWebsiteUrl(event.target.value)}
                />
              </Field>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <span className="text-xs text-muted-foreground">{t("requiredNotice")}</span>
              <Button type="submit" loading={pending}>
                {t("saveAndContinue")}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      {currentStep === "connect" ? (
        <Card
          title={t("billing.title")}
          actions={
            <span
              className={`rounded-sm border px-2.5 py-0.5 text-xs font-medium ${
                data.status.billingDone
                  ? "border-success/40 bg-success-soft text-foreground"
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
                variant={billingForm === key ? "secondary" : "outline"}
                onClick={() => pickBillingForm(key)}
              >
                {label}
              </Button>
            ))}
          </div>

          <div className="mb-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {visibleBillingCards.map((provider) => {
              const Icon = provider.icon;
              const selected = billingProvider === provider.key;
              const primary = isPrimaryBilling(provider.key);
              return (
                <Fragment key={provider.key}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setBillingProvider(provider.key)}
                    className={`flex cursor-pointer flex-col gap-2 rounded-xl border p-3 text-left transition-colors hover:border-primary/50 ${
                      selected
                        ? "border-primary bg-secondary/40"
                        : primary
                          ? "bg-muted/25 hover:bg-muted/50"
                          : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`flex size-8 items-center justify-center rounded-lg bg-background ${
                          selected || primary ? "text-primary" : "text-muted-foreground"
                        }`}
                      >
                        <Icon className="size-4" aria-hidden />
                      </span>
                      {provider.done ? (
                        <span className="inline-flex items-center gap-1 rounded-sm border border-success/40 bg-success-soft px-2 py-0.5 text-xs font-medium text-foreground">
                          <Check className="size-3 text-success-foreground" aria-hidden />
                          {t("billing.statusConnected")}
                        </span>
                      ) : null}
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
                compact
                data={{
                  connection: data.billing.stripe.connection,
                  webhookUrl: data.billing.stripe.webhookUrl,
                  appUrl: data.appUrl,
                  requiredEvents: data.billing.stripe.requiredEvents,
                  platforms: data.billing.stripe.platforms,
                }}
                keyName={keyName}
              />
              <div className="mt-3 border-t pt-4">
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
                    loading={pending}
                    disabled={!data.billing.stripe.apiKeyConfigured}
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
                    loading={pending}
                    disabled={!data.billing.stripe.apiKeyConfigured}
                    onClick={() => void run(() => importCatalogFn(), tst("importCatalog"))}
                  >
                    {tst("importCatalog")}
                  </Button>
                </div>
                {data.billing.stripe.permissions ? (
                  <details className="mt-3 rounded-lg bg-muted/50 p-3 text-xs">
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
            billingProvider === "dodo" ||
            billingProvider === "waffo" ? (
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

          <div className="mt-4 border-t pt-4">
            {data.status.billingDone ? null : (
              <p className="m-0 mb-4 text-xs text-muted-foreground">{t("billing.skipNote")}</p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button type="button" variant="outline" onClick={() => goTo("brand")}>
                {t("back")}
              </Button>
              <Button
                type="button"
                variant={data.status.billingDone ? "default" : "outline"}
                onClick={() => goTo("program")}
              >
                {data.status.billingDone ? t("continue") : t("billing.connectLater")}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            </div>
          </div>
        </Card>
      ) : null}

      {currentStep === "program" ? (
        <Card title={t("program.title")}>
          <p className="mb-4 text-sm text-muted-foreground">{t("program.description")}</p>
          {primaryProgram ? (
            <div className="mb-4 rounded-xl border border-success/40 bg-success-soft p-4 text-sm">
              <div className="flex items-center gap-2 font-semibold">
                <Check className="size-4 text-success-foreground" aria-hidden />
                {t("program.alreadyCreated", { name: primaryProgram.name })}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{joinUrl}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t("program.editHint")}</p>
            </div>
          ) : null}
          <form
            className="grid grid-cols-[minmax(0,1fr)] gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (primaryProgram) {
                void run(async () => {
                  await savePolicySettings();
                  await updateProgramFn({
                    data: {
                      id: primaryProgram.id,
                      ...programTerms(),
                      // A coupon in the payment provider cannot change its terms.
                      ...(primaryProgram.couponId ? {} : { discount: programDiscount() }),
                      endsAt: primaryProgram.endsAt,
                    },
                  });
                  return true;
                }, tc("saved")).then((saved) => {
                  if (saved) goTo("install");
                });
                return;
              }
              void run(async () => {
                await savePolicySettings();
                return createProgramFn({
                  data: {
                    ...programTerms(),
                    ...(programForm.slug.trim() ? { slug: programForm.slug.trim() } : {}),
                    endsAt: null,
                    discount: programDiscount(),
                  },
                });
              }, tc("createdToast")).then((createdId) => {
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
                      <div className="mt-0.5 text-xs text-muted-foreground">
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
                  hint={tp("slugHint", {
                    url: joinPageUrl(data.appUrl, programForm.slug, programForm.name),
                  })}
                >
                  <Input
                    maxLength={63}
                    pattern="[a-zA-Z0-9][a-zA-Z0-9\-]*"
                    placeholder={slugify(programForm.name)}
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

              {paymentsConnected ? (
                <>
                  <div className="sm:col-span-2">
                    <ProgramProductsField
                      webCatalog={data.webCatalog}
                      storeCatalog={data.storeCatalog}
                      stores={data.stores}
                      storeNotes={
                        data.status.billingConnected.app_store ||
                        data.status.billingConnected.google_play
                      }
                      eligible={programForm.eligible}
                      onEligible={(eligible) => setField("eligible", eligible)}
                      webLocked={Boolean(primaryProgram?.couponId)}
                      selection={programForm.storeProducts}
                      onSelection={(rows) => setField("storeProducts", rows)}
                    />
                  </div>

                  {primaryProgram?.couponId ? null : (
                    <div className="grid gap-3 rounded-xl border bg-secondary/50 p-4 sm:col-span-2">
                      {discountSource ? (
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
                          {data.promotionCodesAvailable ? null : (
                            <p className="text-xs text-muted-foreground">
                              {tp("discountWithoutStripe")}
                            </p>
                          )}
                        </div>
                      ) : (
                        <div className="grid gap-1">
                          <span className="text-sm font-semibold">{tp("discount")}</span>
                          <p className="text-xs text-muted-foreground">{tp("discountNoSource")}</p>
                        </div>
                      )}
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
                </>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-secondary/50 p-4 sm:col-span-2">
                  <p className="m-0 min-w-0 flex-1 basis-64 text-xs text-muted-foreground">
                    {t("program.connectFirst")}
                  </p>
                  <Button type="button" size="sm" variant="outline" onClick={() => goTo("connect")}>
                    {t("program.connectCta")}
                  </Button>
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

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-1 sm:col-span-2">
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
              <div className="sm:col-span-2">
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
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
              <Button type="button" variant="outline" onClick={() => goTo("connect")}>
                {t("back")}
              </Button>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
                <span className="text-xs text-muted-foreground">{t("requiredNotice")}</span>
                <Button type="submit" loading={pending}>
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
          actions={<StatusBadge state={trackingDone ? "verified" : "pending"} />}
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
                variant={installPlatform === key ? "secondary" : "outline"}
                onClick={() => setInstallPlatform(key)}
              >
                {label}
              </Button>
            ))}
          </div>

          {installPlatform === "web" ? (
            <>
              <InstallGuide data={data.install} framed={false} provider={billingProvider} />
              <details className="mt-3 rounded-lg bg-muted/50 p-3 text-sm">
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

              <div className="border-t pt-4 first:border-t-0 first:pt-0">
                <div className="mb-2 text-sm font-medium">{t("install.mobileStep1")}</div>
                <CodeBlock
                  code={`npx expo install @betterrewards/expo expo-secure-store

// app.config.ts → plugins
["@betterrewards/expo", { instanceUrl: "${data.appUrl}" }]`}
                />
              </div>

              <div className="border-t pt-4 first:border-t-0 first:pt-0">
                <div className="mb-2 text-sm font-medium">{t("install.mobileStep2")}</div>
                <CodeBlock
                  code={`// app/_layout.tsx
import { Linking } from "react-native";
${bp.revenuecat ? 'import Purchases from "react-native-purchases";\n' : ""}import { BetterRewardsProvider } from "@betterrewards/expo";

export default function RootLayout() {
  // userId = the id your app gives the store${bp.revenuecat ? " (RevenueCat appUserID)" : "\n  // (appAccountToken / obfuscatedAccountId)"}
  return (
    <BetterRewardsProvider linking={Linking} userId={user?.id}${bp.revenuecat ? " revenueCat={Purchases}" : ""}>
      <Stack />
    </BetterRewardsProvider>
  );
}`}
                />
              </div>

              <div className="border-t pt-4 first:border-t-0 first:pt-0">
                <div className="mb-2 text-sm font-medium">{t("install.mobileStep3")}</div>
                <p className="mb-2 mt-0 text-xs text-muted-foreground">
                  {t("install.mobileStep3Hint")}
                </p>
                <CodeBlock
                  code={`// components/Paywall.tsx: a "partner code" box on your paywall
import { usePartnerCode } from "@betterrewards/expo";

const { code, setCode, apply, error, partner } = usePartnerCode();
// <TextInput value={code} onChangeText={setCode} />
// <Button title="Apply" onPress={() => apply()} />${
                    bp.revenuecat
                      ? ""
                      : `

// After each purchase, and on start with getAvailablePurchases():
await reportPurchases(purchases); // from useBetterRewards()`
                  }`}
                />
              </div>

              <div className="border-t pt-4 first:border-t-0 first:pt-0">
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
                      <Check className="size-3.5 text-success-foreground" aria-hidden />
                    ) : (
                      <Circle className="size-3.5 text-muted-foreground" aria-hidden />
                    )}
                    {t("launch.readiness.mobileEvents")}
                  </li>
                  <li className="flex items-center gap-1.5">
                    {data.status.attributionDone ? (
                      <Check className="size-3.5 text-success-foreground" aria-hidden />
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
        </Card>
      ) : null}

      {currentStep === "install" ? (
        <Card className="mt-4">
          {!trackingDone ? (
            <p className="m-0 mb-4 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-soft p-3 text-xs">
              <AlertTriangle className="mt-0.5 size-4 flex-none" aria-hidden />
              {t("install.skipWarning")}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="outline" onClick={() => goTo("program")}>
              {t("back")}
            </Button>
            {trackingDone ? (
              <Button type="button" onClick={() => goTo("launch")}>
                {t("continue")}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            ) : (
              <Button type="button" variant="outline" onClick={() => goTo("launch")}>
                {t("skipForNow")}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            )}
          </div>
        </Card>
      ) : null}

      {currentStep === "launch" ? (
        <Card title={t("launch.profileTitle")} className="mb-4">
          <p className="mb-4 text-sm text-muted-foreground">{t("launch.profileDescription")}</p>
          <form
            ref={profileForm}
            className="grid grid-cols-[minmax(0,1fr)] gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void run(saveProfile, tc("saved"));
            }}
          >
            <Field
              label={ts("logo")}
              hint={ts(hosting.customFavicon ? "logoHint" : "logoHintDefaultIcon")}
              htmlFor="ob-logo"
            >
              <BrandLogoField
                id="ob-logo"
                value={logoUrl}
                onChange={setLogoUrl}
                fallbackName={businessName.trim() || t("previewNameFallback")}
                httpsTitle={t("brand.httpsOnly")}
              />
            </Field>
            <Field
              label={tpp("tagline")}
              hint={tpp("taglineHint", { max: TAGLINE_MAX })}
              htmlFor="ob-tagline"
            >
              <Input
                id="ob-tagline"
                maxLength={TAGLINE_MAX}
                placeholder={tpp("taglinePlaceholder")}
                value={tagline}
                onChange={(event) => setTagline(event.target.value)}
              />
            </Field>
            <Field label={ts("about")} hint={ts("aboutHint")} htmlFor="ob-about">
              <Textarea
                id="ob-about"
                rows={4}
                maxLength={ABOUT_MAX}
                value={about}
                onChange={(event) => setAbout(event.target.value)}
              />
            </Field>
            <Field label={ts("contactEmail")} hint={ts("contactEmailHint")} htmlFor="ob-contact">
              <Input
                id="ob-contact"
                type="email"
                maxLength={254}
                placeholder="partners@example.com"
                value={contactEmail}
                onChange={(event) => setContactEmail(event.target.value)}
              />
            </Field>
            <p className="text-xs text-muted-foreground">
              {t.rich("launch.productPage", {
                link: (chunks) => (
                  <Link to="/admin/product-page" className="underline underline-offset-4">
                    {chunks}
                  </Link>
                ),
              })}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                {logoUrl.trim() && about.trim() ? null : t("launch.profileMissing")}
              </span>
              <Button type="submit" variant="outline" loading={pending}>
                {tc("save")}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      {currentStep === "launch" ? (
        <Card title={t("launch.title")}>
          <p className="mb-4 text-sm text-muted-foreground">{t("launch.description")}</p>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
            <div
              className={`rounded-xl border p-4 ${
                live ? "border-success/40 bg-success-soft" : "border-warning/40 bg-warning-soft"
              }`}
            >
              <div className="mb-2 text-sm font-semibold">{t("launch.readinessTitle")}</div>
              {data.status.launchReady ? (
                <div className="mb-3 flex items-center gap-2 type-section">
                  <Check className="size-5 text-success-foreground" aria-hidden />
                  {live ? t("launch.liveTitle") : t("launch.testTitle")}
                </div>
              ) : null}
              <ul className="m-0 grid grid-cols-[minmax(0,1fr)] list-none gap-1.5 p-0 text-sm">
                {readiness.map((item) => (
                  <li key={item.key} className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2">
                      {item.done ? (
                        <Check className="size-4 flex-none text-success-foreground" aria-hidden />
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
                {live
                  ? t("launch.allReady")
                  : data.status.launchReady
                    ? t("launch.testReady")
                    : t("launch.notReady")}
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
              </div>
            </div>

            <div className="rounded-xl bg-muted/50 p-4">
              <div className="mb-2 text-xs font-medium text-muted-foreground">
                {t("launch.shareHeading")}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 grow basis-64">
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
                className="grid gap-3 border-t pt-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!profileValid()) return;
                  void run(async () => {
                    // The invitation carries the logo and the contact address.
                    await saveProfile();
                    return invitePartnersFn({
                      data: { programId: primaryProgram.id, text: inviteText },
                    });
                  }).then((result) => {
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
                    loading={pending}
                    disabled={!inviteText.trim()}
                  >
                    {tpt("sendInvites")}
                  </Button>
                </div>
              </form>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
              <Button type="button" variant="outline" onClick={() => goTo("install")}>
                {t("back")}
              </Button>
              <Button
                type="button"
                variant={data.status.launchReady ? "default" : "outline"}
                loading={pending}
                onClick={() => {
                  if (!profileValid()) return;
                  void run(async () => {
                    await saveProfile();
                    return completeAdminOnboardingFn();
                  }).then((result) => {
                    if (result?.ok) void router.navigate({ to: "/admin" });
                  });
                }}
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
