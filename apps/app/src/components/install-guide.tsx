import type { BillingProvider } from "../lib/provider-ids";
import { useRouter } from "@tanstack/react-router";
import { Check, Copy, ExternalLink } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Card, CopyField, Field, StatusBadge } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { billingProviderInfo, CODE_ONLY_LINK_PROVIDERS } from "~/lib/billing-providers";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import { formatCleanUrl, snippetTag } from "~/lib/links";
import { toneClassName } from "~/lib/tone";
import { cn } from "~/lib/utils";

export type InstallGuideData = {
  appUrl: string;
  checkCode: string;
  verifiedAt: Date | string | null;
  verifiedOrigin: string | null;
  attributionVerifiedAt: Date | string | null;
  landingUrl: string | null;
  /** Legacy referral parameters; the snippet tag lists them in data-params. */
  legacyParams: string[];
  /** The owner's other domains; the snippet tag lists them in data-outbound. */
  outboundDomains: string[];
  /** The ready web payment providers, most preferred first: step 2 shows how each takes the click. */
  webProviders: BillingProvider[];
  /** A sale was credited by discount code at a provider whose links cannot carry the click. */
  codeSaleDone: boolean;
};

const SNIPPET_WATCH_MS = 2 * 60_000;
const SNIPPET_SLOW_MS = 10_000;
const PAYMENT_WATCH_MS = 15 * 60_000;
const POLL_MS = 3000;

export function CodeBlock({ code }: { code: string }) {
  const tc = useTranslations("common");
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative min-w-0">
      {/* w-0 min-w-full: long lines scroll inside the block instead of widening the page. */}
      <pre className="w-0 max-w-full min-w-full overflow-x-auto rounded-md border bg-muted p-3 pr-20 font-mono text-xs leading-relaxed">
        <code>{code}</code>
      </pre>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="absolute top-2 right-2 h-7 bg-card/90 px-2 text-xs"
        onClick={() => {
          void navigator.clipboard.writeText(code).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? (
          <Check className="size-3" aria-hidden />
        ) : (
          <Copy className="size-3" aria-hidden />
        )}
        {copied ? tc("copied") : tc("copy")}
      </Button>
    </div>
  );
}

function testLink(page: string, code: string): string | null {
  try {
    const url = new URL(page);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.searchParams.set("via", code);
    return formatCleanUrl(url);
  } catch {
    return null;
  }
}

const reportedSince = (value: Date | string | null, since: number | null) =>
  since !== null && value !== null && new Date(value).getTime() >= since;

const STRIPE_SAMPLE = `// On your server, when you create the Stripe Checkout Session:
const referral = cookies.get("betterrewards_referral"); // set by the snippet

await stripe.checkout.sessions.create({
  mode: "subscription",
  line_items,
  success_url,
  ...(referral ? { metadata: { betterrewards_referral: referral } } : {}),
});`;

const STRIPE_SIGNUP_SAMPLE = `// Optional (for long free trials / Safari > 7 days):
// If you create Stripe customers at signup, tag them once too:
await stripe.customers.create({
  email,
  ...(referral ? { metadata: { betterrewards_referral: referral } } : {}),
});`;

const PADDLE_SAMPLE = `// In the browser, when you open Paddle Checkout:
const referral = window.BetterRewards?.getClickId(); // set by the snippet

Paddle.Checkout.open({
  items: [{ priceId: "pri_…", quantity: 1 }],
  ...(referral ? { customData: { betterrewards_referral: referral } } : {}),
});`;

const POLAR_SAMPLE = `// On your server, when you create the Polar checkout:
const referral = cookies.get("betterrewards_referral"); // set by the snippet

// With a test token: https://sandbox-api.polar.sh
await fetch("https://api.polar.sh/v1/checkouts/", {
  method: "POST",
  headers: { Authorization: \`Bearer \${POLAR_ACCESS_TOKEN}\`, "Content-Type": "application/json" },
  body: JSON.stringify({
    products: [productId],
    success_url,
    ...(referral ? { metadata: { betterrewards_referral: referral } } : {}),
  }),
});`;

const CREEM_SAMPLE = `// On your server, when you create the Creem checkout:
const referral = cookies.get("betterrewards_referral"); // set by the snippet

// With a test key: https://test-api.creem.io
await fetch("https://api.creem.io/v1/checkouts", {
  method: "POST",
  headers: { "x-api-key": CREEM_API_KEY, "Content-Type": "application/json" },
  body: JSON.stringify({
    product_id: "prod_…",
    success_url,
    ...(referral ? { metadata: { betterrewards_referral: referral } } : {}),
  }),
});`;

const DODO_SAMPLE = `// On your server, when you create the Dodo Payments checkout session:
const referral = cookies.get("betterrewards_referral"); // set by the snippet

// With a test key: https://test.dodopayments.com
await fetch("https://live.dodopayments.com/checkouts", {
  method: "POST",
  headers: { Authorization: \`Bearer \${DODO_API_KEY}\`, "Content-Type": "application/json" },
  body: JSON.stringify({
    product_cart: [{ product_id: "pdt_…", quantity: 1 }],
    return_url,
    ...(referral ? { metadata: { betterrewards_referral: referral } } : {}),
  }),
});`;

const WAFFO_SAMPLE = `// On your server, when you create the Waffo Pancake checkout session:
import { WaffoPancake } from "@waffo/pancake-ts";

const waffo = new WaffoPancake({ merchantId: WAFFO_MERCHANT_ID, privateKey: WAFFO_PRIVATE_KEY });
const referral = cookies.get("betterrewards_referral"); // set by the snippet

const session = await waffo.checkout.createSession({
  productId: "PROD_…",
  currency: "USD",
  successUrl,
  allowPromotionCodes: true, // lets customers type a partner's code
  ...(referral ? { metadata: { betterrewards_referral: referral } } : {}),
});
// Send the customer to session.checkoutUrl`;

const WAFFO_LINK_SAMPLE = `<!-- After the snippet: adds the partner's discount code to your product links -->
<script>
  addEventListener("load", async () => {
    const promotion = await window.BetterRewards?.getPromotionCode();
    if (!promotion) return; // no partner, or their program has no discount
    for (const link of document.querySelectorAll('a[href*=".waffo.ai/store/"]')) {
      const url = new URL(link.href);
      url.searchParams.set("discount_code", promotion.code);
      link.href = url.href;
    }
  });
</script>`;

/** The web providers step 2 can explain, with the code each one's checkout takes. */
const CHECKOUT_SAMPLES = {
  stripe: [STRIPE_SAMPLE, STRIPE_SIGNUP_SAMPLE],
  paddle: [PADDLE_SAMPLE],
  polar: [POLAR_SAMPLE],
  creem: [CREEM_SAMPLE],
  dodo: [DODO_SAMPLE],
  waffo: [WAFFO_SAMPLE],
} as const;
type CheckoutProvider = keyof typeof CHECKOUT_SAMPLES;
const CHECKOUT_PROVIDERS: CheckoutProvider[] = [
  "stripe",
  "paddle",
  "polar",
  "creem",
  "dodo",
  "waffo",
];
const isCheckoutProvider = (provider: BillingProvider): provider is CheckoutProvider =>
  provider in CHECKOUT_SAMPLES;

/**
 * The four install steps: snippet, pass the click to the payment provider's checkout, and two
 * checks that prove each half works. Step 2 shows the connected web providers (all of them when
 * none is connected yet). Used by the Install page (`framed`, one card per step) and the setup wizard.
 */
export function InstallGuide({
  data,
  framed,
  provider,
}: {
  data: InstallGuideData;
  framed: boolean;
  /** The provider picked elsewhere on the page (the wizard): step 2 shows it, whatever is connected. */
  provider?: BillingProvider;
}) {
  const t = useTranslations("install");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const router = useRouter();
  const [page, setPage] = useState(data.landingUrl ?? "https://");
  const connected = data.webProviders.filter(isCheckoutProvider);
  const suggested = provider && isCheckoutProvider(provider) ? provider : null;
  const checkoutProviders =
    connected.length === 0
      ? CHECKOUT_PROVIDERS
      : suggested && !connected.includes(suggested)
        ? [suggested, ...connected]
        : connected;
  // Follows the suggestion until the owner picks a tab here.
  const [pickedProvider, setCheckoutProvider] = useState<CheckoutProvider | null>(null);
  const checkoutProvider = pickedProvider ?? suggested ?? checkoutProviders[0] ?? "stripe";
  const [checkoutPath, setCheckoutPath] = useState<"code" | "noCode">("code");
  /** The picked way credits sales by the partner's discount code, not by the click. */
  const codeOnly = checkoutPath === "noCode" && CODE_ONLY_LINK_PROVIDERS.includes(checkoutProvider);
  const [snippetSince, setSnippetSince] = useState<number | null>(null);
  const [paymentSince, setPaymentSince] = useState<number | null>(null);

  // No report after a while: say what usually is wrong, while still waiting.
  const [snippetSlow, setSnippetSlow] = useState(false);

  const snippetVerified = Boolean(data.verifiedAt);
  const paymentVerified = Boolean(data.attributionVerifiedAt);
  const snippetWaiting = snippetSince !== null && !reportedSince(data.verifiedAt, snippetSince);
  const paymentWaiting =
    paymentSince !== null && !reportedSince(data.attributionVerifiedAt, paymentSince);
  const link = testLink(page, data.checkCode);
  const snippet = snippetTag(data.appUrl, data);
  const isLocalhost = (() => {
    try {
      const host = new URL(data.appUrl).hostname;
      return host === "localhost" || host === "127.0.0.1" || host === "::1";
    } catch {
      return false;
    }
  })();

  // While a check is pending, reload the status until it reports or the watch times out.
  useEffect(() => {
    if (!snippetWaiting && !paymentWaiting) return undefined;
    const timer = setInterval(() => void router.invalidate(), POLL_MS);
    return () => clearInterval(timer);
  }, [snippetWaiting, paymentWaiting, router]);
  useEffect(() => {
    if (!snippetWaiting) return undefined;
    const slow = setTimeout(() => setSnippetSlow(true), SNIPPET_SLOW_MS);
    const stop = setTimeout(() => setSnippetSince(null), SNIPPET_WATCH_MS);
    return () => {
      clearTimeout(slow);
      clearTimeout(stop);
    };
  }, [snippetWaiting]);
  useEffect(() => {
    if (!paymentWaiting) return undefined;
    const stop = setTimeout(() => setPaymentSince(null), PAYMENT_WATCH_MS);
    return () => clearTimeout(stop);
  }, [paymentWaiting]);

  const section = (
    key: string,
    title: string,
    hint: string,
    body: ReactNode,
    status?: "active" | "pending",
  ) =>
    framed ? (
      <Card key={key} title={title} actions={status ? <StatusBadge state={status} /> : undefined}>
        <p className="mb-3 text-sm text-muted-foreground">{hint}</p>
        {body}
      </Card>
    ) : (
      <div key={key} className="min-w-0 border-t pt-4 first:border-t-0 first:pt-0">
        <div className="mb-1 flex items-center justify-between gap-2">
          <div className="text-sm font-medium">{title}</div>
          {status ? <StatusBadge state={status} /> : null}
        </div>
        <p className="mb-2 text-xs text-muted-foreground">{hint}</p>
        {body}
      </div>
    );

  return (
    <div className={framed ? "grid min-w-0 gap-4" : "grid min-w-0 gap-3"}>
      {section(
        "snippet",
        t("step1"),
        t("step1Hint"),
        <div className="grid gap-2">
          <CopyField value={snippet} />
          {isLocalhost ? (
            <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-soft p-3 text-xs">
              {t("localhostHint")}
            </p>
          ) : null}
        </div>,
      )}
      {section(
        "checkout",
        t("step2"),
        t("step2Hint"),
        <div className="grid min-w-0 gap-3">
          {checkoutProviders.length > 1 ? (
            <div className="flex flex-wrap gap-2" role="tablist" aria-label={t("step2Provider")}>
              {checkoutProviders.map((name) => (
                <Button
                  key={name}
                  type="button"
                  role="tab"
                  aria-selected={checkoutProvider === name}
                  size="sm"
                  variant={checkoutProvider === name ? "secondary" : "ghost"}
                  onClick={() => setCheckoutProvider(name)}
                >
                  {billingProviderInfo(name).label}
                </Button>
              ))}
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2" role="tablist" aria-label={t("step2")}>
            {(["code", "noCode"] as const).map((key) => (
              <Button
                key={key}
                type="button"
                role="tab"
                aria-selected={checkoutPath === key}
                size="sm"
                variant={checkoutPath === key ? "secondary" : "outline"}
                onClick={() => setCheckoutPath(key)}
              >
                {t(`checkouts.${checkoutProvider}.${key}`)}{" "}
                {key === "noCode" && CODE_ONLY_LINK_PROVIDERS.includes(checkoutProvider) ? (
                  <span
                    className={cn(
                      "rounded-sm px-1.5 py-0.5 text-xs font-medium",
                      toneClassName("pending", "badge"),
                    )}
                  >
                    {t("codeOnlyBadge")}
                  </span>
                ) : null}
              </Button>
            ))}
          </div>
          {checkoutPath === "noCode" ? (
            <div className="grid min-w-0 gap-3">
              <p
                className={cn(
                  "rounded-lg border p-3 text-sm",
                  codeOnly
                    ? "border-warning/40 bg-warning-soft"
                    : "border-success/40 bg-success-soft",
                )}
              >
                {t(`checkouts.${checkoutProvider}.noCodeHint`)}
              </p>
              {codeOnly ? (
                <>
                  <p className="text-xs text-muted-foreground">{t("codeOnlyLinkHint")}</p>
                  <CodeBlock code={WAFFO_LINK_SAMPLE} />
                </>
              ) : null}
            </div>
          ) : (
            <div className="grid min-w-0 gap-3">
              <p className="text-xs text-muted-foreground">
                {t(`checkouts.${checkoutProvider}.codeHint`)}
              </p>
              {CHECKOUT_SAMPLES[checkoutProvider].map((code) => (
                <CodeBlock key={code} code={code} />
              ))}
            </div>
          )}
        </div>,
      )}
      {section(
        "check-snippet",
        t("step3"),
        t("step3Hint"),
        <div className="grid gap-3">
          <Field label={t("pageLabel")} htmlFor="install-page">
            <Input
              id="install-page"
              type="url"
              value={page}
              onChange={(event) => setPage(event.target.value)}
            />
          </Field>
          <div>
            <Button
              type="button"
              variant={framed ? "default" : "outline"}
              asChild={Boolean(link)}
              disabled={!link}
              onClick={() => {
                const since = Date.now() - 2000;
                setSnippetSince(since);
                setSnippetSlow(false);
                // The test page also sets the test click; the owner's next payment proves step 2.
                setPaymentSince(since);
              }}
            >
              {link ? (
                <a href={link} target="_blank" rel="noreferrer">
                  {t("openTest")}
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
              ) : (
                t("openTest")
              )}
            </Button>
          </div>
          <p role="status" data-testid="install-status" className="text-sm">
            {snippetWaiting
              ? t("waiting")
              : snippetVerified
                ? t("verified", {
                    origin: data.verifiedOrigin ?? "",
                    date: formatDateTime(data.verifiedAt, locale, timeZone),
                  })
                : t("notVerified")}
          </p>
          {snippetSlow && !reportedSince(data.verifiedAt, snippetSince) ? (
            <p className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-xs">
              {t("troubleshoot")}
            </p>
          ) : null}
        </div>,
        snippetVerified ? "active" : "pending",
      )}
      {section(
        "check-payment",
        codeOnly ? t("step4Code") : t("step4"),
        codeOnly ? t("step4CodeHint") : t("step4Hint"),
        <div className="grid gap-3">
          <div>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setPaymentSince((current) => current ?? Date.now() - PAYMENT_WATCH_MS);
                void router.invalidate();
              }}
            >
              {t("attributionWatch")}
            </Button>
          </div>
          <p role="status" data-testid="attribution-status" className="text-sm">
            {codeOnly
              ? data.codeSaleDone
                ? t("codeSaleVerified")
                : t("codeSaleNotVerified")
              : paymentWaiting
                ? t("attributionWaiting")
                : paymentVerified
                  ? t("attributionVerified", {
                      date: formatDateTime(data.attributionVerifiedAt, locale, timeZone),
                    })
                  : t("attributionNotVerified")}
          </p>
        </div>,
        (codeOnly ? data.codeSaleDone : paymentVerified) ? "active" : "pending",
      )}
    </div>
  );
}
