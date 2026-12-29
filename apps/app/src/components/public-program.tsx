import { currencyExponent, type PayeeMethod } from "@betterrewards/core";
import type { BillingPlatform } from "../lib/provider-ids";
import {
  ArrowRight,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  Gift,
  Link2,
  RotateCw,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "use-intl";
import { OidcButton, oidcDisplayName, startOidcSignIn } from "~/components/oidc-sign-in";
import { ButtonSpinner } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { authClient } from "~/lib/auth-client";
import { errorMessage, formatMoney } from "~/lib/format";
import { cn } from "~/lib/utils";

const noLinkSubscription = () => () => {};
const readLinkError = () => new URLSearchParams(window.location.search).has("error");

export type PublicProgramItem = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  destinationUrl: string;
  rateType: "percent" | "flat";
  rateBps: number | null;
  rateAmount: number | null;
  rateCurrency: string | null;
  durationKind: "first_payment" | "fixed_months" | "lifetime";
  durationMonths: number | null;
  holdDays: number;
  attributionWindowDays: number;
  attributionModel: "last_click" | "first_click";
  discountBps: number | null;
  defaultEstimatePrice: { amountMajor: number; currency: string };
};

export function formatPercent(bps: number): string {
  const value = bps / 100;
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/\.?0+$/, "")}%`;
}

export function formatHeadlineCommission(program: PublicProgramItem, locale: string): string {
  return program.rateType === "percent"
    ? formatPercent(program.rateBps ?? 0)
    : formatMoney(program.rateAmount ?? 0, program.rateCurrency ?? "usd", locale);
}

export function sampleReferralLink(destinationUrl: string | null | undefined): string | null {
  if (!destinationUrl) return null;
  try {
    const parsed = new URL(destinationUrl);
    return `${parsed.host}/?via=yourname`;
  } catch {
    return null;
  }
}

export function usePublicFormatters() {
  const t = useTranslations("publicPages");
  const tj = useTranslations("join");
  const locale = useLocale();

  const durationText = (
    durationKind: PublicProgramItem["durationKind"],
    durationMonths: number | null,
  ) =>
    durationKind === "first_payment"
      ? tj("durationFirst")
      : durationKind === "fixed_months"
        ? tj("durationMonths", { months: durationMonths ?? 0 })
        : tj("durationLifetime");

  const durationShort = (
    durationKind: PublicProgramItem["durationKind"],
    durationMonths: number | null,
  ) =>
    durationKind === "first_payment"
      ? t("durationShortFirst")
      : durationKind === "fixed_months"
        ? t("durationShortMonths", { months: durationMonths ?? 0 })
        : t("durationShortLifetime");

  const formatPlatforms = (platforms: readonly BillingPlatform[]) =>
    platforms
      .map((platform) =>
        platform === "web"
          ? t("platforms.web")
          : platform === "ios"
            ? t("platforms.ios")
            : t("platforms.android"),
      )
      .join(" · ");

  const formatPayoutMethods = (methods: readonly PayeeMethod[]) =>
    methods
      .filter((method) => method !== "other")
      .map((method) =>
        method === "paypal"
          ? t("payoutMethods.paypal")
          : method === "wise"
            ? t("payoutMethods.wise")
            : method === "bank_transfer"
              ? t("payoutMethods.bank_transfer")
              : t("payoutMethods.alipay"),
      )
      .join(", ");

  const formatMinimums = (minimums: Record<string, number>) => {
    const entries = Object.entries(minimums).filter(([, amount]) => amount > 0);
    if (entries.length === 0) return null;
    return entries.map(([currency, amount]) => formatMoney(amount, currency, locale)).join(", ");
  };

  return {
    durationText,
    durationShort,
    formatPlatforms,
    formatPayoutMethods,
    formatMinimums,
  };
}

const CUSTOMER_PRESETS = [25, 50, 100, 200] as const;

/**
 * Interactive earnings calculator used on both `/` (multi-program switcher) and `/join/$slug`.
 * Seeds the average payment input from real Stripe catalog prices when available.
 */
export function ProgramEarningsCalculator(props: {
  programs: readonly PublicProgramItem[];
  compact?: boolean;
  cta?: (program: PublicProgramItem) => ReactNode;
}) {
  const t = useTranslations("publicPages");
  const tj = useTranslations("join");
  const locale = useLocale();
  const { durationShort } = usePublicFormatters();

  const [selectedId, setSelectedId] = useState(props.programs[0]?.id ?? "");
  const activeProgram = props.programs.find((item) => item.id === selectedId) ?? props.programs[0];
  const [customers, setCustomers] = useState(50);
  const [priceByProgram, setPriceByProgram] = useState<Record<string, number>>(() =>
    Object.fromEntries(
      props.programs.map((item) => [item.id, item.defaultEstimatePrice.amountMajor]),
    ),
  );

  if (!activeProgram) return null;

  const currency =
    activeProgram.rateType === "flat"
      ? (activeProgram.rateCurrency ?? "usd")
      : activeProgram.defaultEstimatePrice.currency;
  const exponent = currencyExponent(currency);
  const price = priceByProgram[activeProgram.id] ?? activeProgram.defaultEstimatePrice.amountMajor;
  const perCycleMinor =
    activeProgram.rateType === "percent"
      ? Math.round(
          customers * Math.max(0, price) * 10 ** exponent * ((activeProgram.rateBps ?? 0) / 10_000),
        )
      : customers * (activeProgram.rateAmount ?? 0);

  const recurringMonths =
    activeProgram.durationKind === "lifetime"
      ? 12
      : activeProgram.durationKind === "fixed_months"
        ? Math.min(12, Math.max(1, activeProgram.durationMonths ?? 1))
        : null;
  const hasRecurringTotal = recurringMonths !== null && recurringMonths > 1;
  const cappedToFirstYear =
    activeProgram.durationKind === "lifetime" ||
    (activeProgram.durationKind === "fixed_months" && (activeProgram.durationMonths ?? 1) > 12);
  const headlineMinor = hasRecurringTotal ? perCycleMinor * recurringMonths : perCycleMinor;

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border bg-card",
        props.compact ? "grid gap-0" : "grid lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.95fr)]",
      )}
    >
      <div className="flex flex-col gap-5 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-medium text-muted-foreground">{t("calculatorEyebrow")}</p>
            <h2 className="mt-1 type-section">{tj("estimatorTitle")}</h2>
          </div>
          {props.programs.length > 1 ? (
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label={t("chooseProgram")}>
              {props.programs.map((program) => {
                const selected = program.id === activeProgram.id;
                return (
                  <button
                    key={program.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setSelectedId(program.id)}
                    className={cn(
                      "relative hit-44 inline-flex h-6 items-center rounded-sm border px-3 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                      selected
                        ? "border-primary bg-secondary text-foreground"
                        : "bg-background/70 text-foreground hover:bg-secondary",
                    )}
                  >
                    {program.name}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        <div className="grid gap-4">
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="estimator-customers"
                className="text-xs font-medium text-muted-foreground"
              >
                {tj("estimatorCustomers")}
              </label>
              <div className="flex items-center gap-1.5">
                {CUSTOMER_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setCustomers(preset)}
                    className={cn(
                      "relative hit-44 rounded-sm border px-2.5 py-0.5 font-mono text-xs transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                      customers === preset
                        ? "border-primary bg-secondary text-foreground"
                        : "bg-background/60 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <input
                id="estimator-customers"
                type="range"
                min={1}
                max={200}
                value={customers}
                onChange={(event) => setCustomers(Number(event.target.value))}
                className="w-full accent-primary"
              />
              <span className="w-10 text-right font-mono text-sm font-semibold tabular-nums">
                {customers}
              </span>
            </div>
          </div>

          {activeProgram.rateType === "percent" ? (
            <label className="grid gap-1.5 text-xs">
              <span className="font-medium text-muted-foreground">
                {t(hasRecurringTotal ? "estimatorMonthlyPriceCurrency" : "estimatorPriceCurrency", {
                  currency: currency.toUpperCase(),
                })}
              </span>
              <Input
                type="number"
                min={1}
                max={100000}
                step={5}
                value={price}
                onChange={(event) => {
                  const next = Number(event.target.value) || 0;
                  setPriceByProgram((prev) => ({ ...prev, [activeProgram.id]: next }));
                }}
                className="h-9 max-w-[200px] bg-background text-sm tabular-nums"
              />
            </label>
          ) : null}
        </div>
      </div>

      <div className="relative flex flex-col justify-between gap-5 bg-secondary p-5 text-secondary-foreground sm:p-6">
        <div className="relative">
          <p className="text-xs font-medium text-muted-foreground">
            {activeProgram.name} · {formatHeadlineCommission(activeProgram, locale)}{" "}
            {durationShort(activeProgram.durationKind, activeProgram.durationMonths)}
          </p>
          <div className="mt-3 flex flex-wrap items-baseline gap-2">
            <span className="type-heading text-foreground">
              {formatMoney(headlineMinor, currency, locale)}
            </span>
            <span className="text-xs text-muted-foreground">
              {hasRecurringTotal
                ? cappedToFirstYear
                  ? t("estimatorFirstYear", { months: recurringMonths })
                  : t("estimatorOverMonths", { months: recurringMonths })
                : tj("estimatorPerPayment")}
            </span>
          </div>
          {hasRecurringTotal ? (
            <p className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-card px-3 py-1 text-xs text-foreground ring-1 ring-border">
              {t("estimatorMonthlyBreakdown", {
                amount: formatMoney(perCycleMinor, currency, locale),
              })}
            </p>
          ) : null}
        </div>
        {props.cta ? <div className="relative">{props.cta(activeProgram)}</div> : null}
      </div>
    </div>
  );
}

/** 3-step onboarding walkthrough tailored to the instance's actual approval & payout settings. */
export function HowItWorksSection(props: {
  autoApprove: boolean;
  sampleLink: string | null;
  hasDiscount: boolean;
  payoutDay: number | null;
  payoutMethods: readonly PayeeMethod[];
}) {
  const t = useTranslations("publicPages");
  const { formatPayoutMethods } = usePublicFormatters();
  const methodsText = formatPayoutMethods(props.payoutMethods);

  const steps = [
    {
      num: "1",
      title: props.autoApprove ? t("steps.joinInstantTitle") : t("steps.joinReviewTitle"),
      body: props.autoApprove ? t("steps.joinInstantBody") : t("steps.joinReviewBody"),
    },
    {
      num: "2",
      title: t("steps.shareTitle"),
      body: props.hasDiscount ? t("steps.shareDiscountBody") : t("steps.shareBody"),
      code: props.sampleLink,
    },
    {
      num: "3",
      title: t("steps.earnTitle"),
      body: props.payoutDay
        ? t("steps.earnDayBody", { day: props.payoutDay, methods: methodsText })
        : t("steps.earnManualBody", { methods: methodsText }),
      highlight: true,
    },
  ];

  return (
    <section>
      <h2 className="mb-4 text-sm font-semibold text-muted-foreground">{t("howItWorksHeading")}</h2>
      <div className="grid gap-4 md:grid-cols-3">
        {steps.map((step) => (
          <div key={step.num} className="flex flex-col gap-3 rounded-xl border bg-card p-5">
            <span
              className={cn(
                "flex size-8 items-center justify-center rounded-full font-mono text-xs font-semibold",
                step.highlight
                  ? "bg-primary text-primary-foreground"
                  : "border bg-background text-foreground",
              )}
            >
              {step.num}
            </span>
            <h3 className="type-section">{step.title}</h3>
            <p className="text-sm leading-relaxed text-muted-foreground">{step.body}</p>
            {step.code ? (
              <code className="mt-auto block truncate rounded-lg border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground">
                {step.code}
              </code>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
}

/** 4-card trust & capability strip built purely from configured instance settings. */
export function PartnerPerksGrid(props: {
  platforms: readonly BillingPlatform[];
  payoutMethods: readonly PayeeMethod[];
  payoutDay: number | null;
  payoutMinimums: Record<string, number>;
  maxWindowDays: number;
  maxDiscountBps: number | null;
}) {
  const t = useTranslations("publicPages");
  const { formatPlatforms, formatPayoutMethods, formatMinimums } = usePublicFormatters();
  const platformText = props.platforms.length > 0 ? formatPlatforms(props.platforms) : null;
  const methodsText = formatPayoutMethods(props.payoutMethods);
  const minimumText = formatMinimums(props.payoutMinimums);

  const perks = [
    {
      icon: ShieldCheck,
      title: platformText
        ? t("perks.trackingPlatformsTitle", { platforms: platformText })
        : t("perks.trackingTitle"),
      body: t("perks.trackingBody", { days: props.maxWindowDays }),
    },
    {
      icon: Wallet,
      title: t("perks.payoutsTitle"),
      body: minimumText
        ? t("perks.payoutsMinBody", { methods: methodsText, minimum: minimumText })
        : t("perks.payoutsBody", { methods: methodsText }),
    },
    {
      icon: props.maxDiscountBps ? Gift : Link2,
      title: props.maxDiscountBps
        ? t("perks.discountTitle", { percent: formatPercent(props.maxDiscountBps) })
        : t("perks.customCodeTitle"),
      body: props.maxDiscountBps ? t("perks.discountBody") : t("perks.customCodeBody"),
    },
    {
      icon: BarChart3,
      title: t("perks.dashboardTitle"),
      body: t("perks.dashboardBody"),
    },
  ];

  return (
    <section>
      <h2 className="mb-4 text-sm font-semibold text-muted-foreground">{t("perksHeading")}</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        {perks.map((perk) => (
          <div key={perk.title} className="flex gap-3.5 rounded-xl border bg-card p-5">
            <span className="flex size-9 flex-none items-center justify-center rounded-xl bg-secondary text-primary">
              <perk.icon className="size-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold">{perk.title}</h3>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{perk.body}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Auto-generated FAQ accordion answering the exact questions partners ask before applying. */
export function DynamicProgramFaq(props: {
  programs: readonly PublicProgramItem[];
  autoApprove: boolean;
  payoutDay: number | null;
  payoutMinimums: Record<string, number>;
  payoutMethods: readonly PayeeMethod[];
  platforms: readonly BillingPlatform[];
}) {
  const t = useTranslations("publicPages");
  const { formatPlatforms, formatPayoutMethods, formatMinimums } = usePublicFormatters();

  const maxWindow = Math.max(...props.programs.map((item) => item.attributionWindowDays), 30);
  const hasFirstClick = props.programs.some((item) => item.attributionModel === "first_click");
  const hasLastClick = props.programs.some((item) => item.attributionModel === "last_click");
  const hasRecurring = props.programs.some((item) => item.durationKind !== "first_payment");
  const hasLifetime = props.programs.some((item) => item.durationKind === "lifetime");
  const maxMonths = Math.max(
    ...props.programs.map((item) =>
      item.durationKind === "fixed_months" ? (item.durationMonths ?? 0) : 0,
    ),
    0,
  );
  const maxHold = Math.max(...props.programs.map((item) => item.holdDays), 0);
  const methodsText = formatPayoutMethods(props.payoutMethods);
  const minimumText = formatMinimums(props.payoutMinimums);
  const platformText = props.platforms.length > 0 ? formatPlatforms(props.platforms) : null;

  const items = [
    {
      q: t("faq.trackingQ"),
      a: [
        hasFirstClick && !hasLastClick
          ? t("faq.trackingFirstA", { days: maxWindow })
          : t("faq.trackingLastA", { days: maxWindow }),
        platformText ? t("faq.trackingPlatformsNote", { platforms: platformText }) : null,
      ]
        .filter(Boolean)
        .join(" "),
    },
    {
      q: t("faq.renewalsQ"),
      a: hasLifetime
        ? t("faq.renewalsLifetimeA")
        : hasRecurring && maxMonths > 0
          ? t("faq.renewalsMonthsA", { months: maxMonths })
          : t("faq.renewalsFirstA"),
    },
    {
      q: t("faq.holdQ"),
      a: maxHold > 0 ? t("faq.holdDaysA", { days: maxHold }) : t("faq.holdNoneA"),
    },
    {
      q: t("faq.payoutQ"),
      a: [
        props.payoutDay ? t("faq.payoutDayA", { day: props.payoutDay }) : t("faq.payoutManualA"),
        t("faq.payoutMethodsNote", { methods: methodsText }),
        minimumText
          ? t("faq.payoutMinimumNote", { minimum: minimumText })
          : t("faq.payoutNoMinimumNote"),
      ].join(" "),
    },
    {
      q: t("faq.approvalQ"),
      a: props.autoApprove ? t("faq.approvalInstantA") : t("faq.approvalReviewA"),
    },
  ];

  return (
    <section>
      <h2 className="mb-4 text-sm font-semibold text-muted-foreground">{t("faqHeading")}</h2>
      <div className="divide-y rounded-xl border bg-card">
        {items.map((item) => (
          <details key={item.q} className="group px-5 py-4">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-semibold [&::-webkit-details-marker]:hidden">
              <span>{item.q}</span>
              <ChevronDown
                className="size-4 flex-none text-muted-foreground transition-transform group-open:rotate-180"
                aria-hidden
              />
            </summary>
            <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">{item.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="size-4 flex-none" aria-hidden="true">
      <path
        fill="#FFC107"
        d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.7-.4-3.9z"
      />
      <path
        fill="#FF3D00"
        d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.7-.4-3.9z"
      />
    </svg>
  );
}

/**
 * In-page email / Google sign-in right on `/join/$slug` so visitors can start applying
 * without being bounced away to `/login`.
 */
export function InlineJoinSignIn(props: {
  callbackURL: string;
  googleEnabled: boolean;
  /** The OIDC provider's name, when it is the only way to sign in. */
  onlyOidc: string | null;
  autoApprove: boolean;
  previewOnly?: boolean;
}) {
  const tl = useTranslations("login");
  const t = useTranslations("publicPages");
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [resendCooldown, setResendCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const LINK_ERROR = tl("linkExpired");
  // Back from an expired or already used sign-in link (better-auth adds ?error=…): say so,
  // instead of showing the same form again as if nothing happened.
  const linkError = useSyncExternalStore(noLinkSubscription, readLinkError, () => false);
  const shownError = error ?? (linkError && state === "idle" ? LINK_ERROR : null);

  useEffect(() => {
    if (resendCooldown <= 0) return undefined;
    const timer = setInterval(() => setResendCooldown((prev) => Math.max(0, prev - 1)), 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  function sendLink() {
    if (props.previewOnly) return;
    const trimmed = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError(tl("emailInvalid"));
      return;
    }
    setState("sending");
    setError(null);
    void authClient.signIn
      .magicLink({ email: trimmed, callbackURL: props.callbackURL })
      .then((result) => {
        if (result.error) throw new Error(result.error.message);
        setState("sent");
        setResendCooldown(30);
      })
      .catch((cause: unknown) => {
        setError(errorMessage(cause));
        setState("idle");
      });
  }

  if (state === "sent") {
    return (
      <div className="flex flex-col gap-3 rounded-xl border bg-background p-4">
        <div className="flex items-start gap-2.5">
          <CheckCircle2 className="mt-0.5 size-4 flex-none text-success" aria-hidden />
          <div className="grid gap-1">
            <p role="status" className="m-0 text-sm font-medium">
              {tl("sentTo", { email: email.trim() })}
            </p>
            <p className="m-0 text-xs leading-relaxed text-muted-foreground">{tl("sent")}</p>
          </div>
        </div>
        <p className="m-0 text-xs text-muted-foreground">{tl("sentHint")}</p>
        {shownError ? <p className="m-0 text-xs text-destructive">{shownError}</p> : null}
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            disabled={resendCooldown > 0}
            onClick={sendLink}
            className="relative hit-44 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-semibold text-primary-foreground transition-colors outline-none hover:bg-primary/90 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-55 tabular-nums"
          >
            <RotateCw className="size-3" aria-hidden />
            {resendCooldown > 0 ? tl("resendWait", { seconds: resendCooldown }) : tl("resend")}
          </button>
          <button
            type="button"
            className="text-xs font-semibold underline underline-offset-4"
            onClick={() => {
              setState("idle");
              setError(null);
            }}
          >
            {tl("differentEmail")}
          </button>
        </div>
      </div>
    );
  }

  if (props.onlyOidc) {
    return (
      <div className="flex flex-col gap-2.5">
        <OidcButton
          label={props.onlyOidc}
          primary
          disabled={props.previewOnly}
          onClick={() =>
            startOidcSignIn(props.callbackURL, props.callbackURL.replace(/(?=#|$)/, "?error=sso"))
          }
        />
        {linkError ? (
          <p className="m-0 text-xs text-destructive">
            {tl("ssoOnlyFailed", { provider: oidcDisplayName(props.onlyOidc) })}
          </p>
        ) : null}
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">{t("inlineOidcNote")}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3.5">
      {props.googleEnabled ? (
        <>
          <button
            type="button"
            disabled={props.previewOnly}
            className="flex h-11 w-full cursor-pointer items-center justify-center gap-2.5 rounded-lg border border-input bg-background text-sm font-semibold transition-colors outline-none hover:bg-secondary focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-55"
            onClick={() => {
              if (props.previewOnly) return;
              void authClient.signIn.social({ provider: "google", callbackURL: props.callbackURL });
            }}
          >
            <GoogleMark />
            {tl("google")}
          </button>
          <div className="flex items-center gap-3 text-xs font-medium text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            {tl("orEmail")}
            <span className="h-px flex-1 bg-border" />
          </div>
        </>
      ) : null}

      <form
        noValidate
        className="flex flex-col gap-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          sendLink();
        }}
      >
        <label htmlFor="join-email" className="text-xs font-semibold">
          {tl("emailLabel")}
        </label>
        <input
          id="join-email"
          type="email"
          required
          disabled={props.previewOnly}
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className="h-11 w-full rounded-lg border bg-background px-4 text-sm outline-none placeholder:text-placeholder focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={props.previewOnly || state === "sending"}
          aria-busy={state === "sending" || undefined}
          className="relative flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-primary text-sm font-semibold text-primary-foreground transition-colors outline-none hover:bg-primary/90 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-55"
        >
          <span
            className={cn("inline-flex items-center gap-2", state === "sending" && "invisible")}
          >
            {props.autoApprove ? t("inlineStartInstant") : t("inlineStartApply")}
            <ArrowRight className="size-4" aria-hidden />
          </span>
          {state === "sending" ? <ButtonSpinner /> : null}
        </button>
        {shownError ? <p className="m-0 text-xs text-destructive">{shownError}</p> : null}
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">{t("inlineEmailNote")}</p>
      </form>
    </div>
  );
}
