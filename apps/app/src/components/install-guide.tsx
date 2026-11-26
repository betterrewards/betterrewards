import { useRouter } from "@tanstack/react-router";
import { Check, Copy, ExternalLink } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Card, CopyField, Field, StatusBadge } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import { snippetTag } from "~/lib/links";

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
};

const SNIPPET_WATCH_MS = 2 * 60_000;
const PAYMENT_WATCH_MS = 15 * 60_000;
const POLL_MS = 3000;

function CodeBlock({ code }: { code: string }) {
  const tc = useTranslations("common");
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative min-w-0">
      <pre className="max-w-full overflow-x-auto rounded-md border bg-muted p-3 pr-20 font-mono text-xs leading-relaxed">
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
    return url.toString();
  } catch {
    return null;
  }
}

const reportedSince = (value: Date | string | null, since: number | null) =>
  since !== null && value !== null && new Date(value).getTime() >= since;

const CHECKOUT_SAMPLE = `// On your server, when you create the Stripe Checkout Session:
const clickId = cookies.get("br_click"); // set by the snippet

await stripe.checkout.sessions.create({
  mode: "subscription",
  customer,
  line_items,
  success_url,
  client_reference_id: clickId ?? undefined,
  subscription_data: { metadata: clickId ? { br_click_id: clickId } : {} },
});`;

const SIGNUP_SAMPLE = `// If you create Stripe customers at signup, tag them too,
// so every later payment is credited without a cookie:
await stripe.customers.create({
  email,
  metadata: clickId ? { br_click_id: clickId } : {},
});`;

/**
 * The four install steps: snippet, pass the click to Stripe, and two checks that prove each
 * half works. Used by the Install page (`framed`, one card per step) and the setup wizard.
 */
export function InstallGuide({ data, framed }: { data: InstallGuideData; framed: boolean }) {
  const t = useTranslations("install");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const router = useRouter();
  const [page, setPage] = useState(data.landingUrl ?? "https://");
  const [snippetSince, setSnippetSince] = useState<number | null>(null);
  const [paymentSince, setPaymentSince] = useState<number | null>(null);

  const snippetVerified = Boolean(data.verifiedAt);
  const paymentVerified = Boolean(data.attributionVerifiedAt);
  const snippetWaiting = snippetSince !== null && !reportedSince(data.verifiedAt, snippetSince);
  const paymentWaiting =
    paymentSince !== null && !reportedSince(data.attributionVerifiedAt, paymentSince);
  const link = testLink(page, data.checkCode);
  const snippet = snippetTag(data.appUrl, data);

  // While a check is pending, reload the status until it reports or the watch times out.
  useEffect(() => {
    if (!snippetWaiting && !paymentWaiting) return undefined;
    const timer = setInterval(() => void router.invalidate(), POLL_MS);
    return () => clearInterval(timer);
  }, [snippetWaiting, paymentWaiting, router]);
  useEffect(() => {
    if (!snippetWaiting) return undefined;
    const stop = setTimeout(() => setSnippetSince(null), SNIPPET_WATCH_MS);
    return () => clearTimeout(stop);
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
      <div key={key} className="min-w-0 rounded-lg border p-3">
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
      {section("snippet", t("step1"), t("step1Hint"), <CopyField value={snippet} />)}
      {section(
        "stripe",
        t("step2"),
        t("step2Hint"),
        <div className="grid min-w-0 gap-3">
          <CodeBlock code={CHECKOUT_SAMPLE} />
          <CodeBlock code={SIGNUP_SAMPLE} />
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
        </div>,
        snippetVerified ? "active" : "pending",
      )}
      {section(
        "check-payment",
        t("step4"),
        t("step4Hint"),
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
            {paymentWaiting
              ? t("attributionWaiting")
              : paymentVerified
                ? t("attributionVerified", {
                    date: formatDateTime(data.attributionVerifiedAt, locale, timeZone),
                  })
                : t("attributionNotVerified")}
          </p>
        </div>,
        paymentVerified ? "active" : "pending",
      )}
    </div>
  );
}
