import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { Card, CopyField, Field, PageHeader, StatusBadge } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import { getInstallFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/install")({
  loader: () => getInstallFn(),
  component: InstallPage,
});

function CodeBlock({ code }: { code: string }) {
  return (
    <pre className="overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs leading-relaxed">
      <code>{code}</code>
    </pre>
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

/** Puts the tracking snippet on the owner's site and proves it works. */
function InstallPage() {
  const t = useTranslations("install");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const router = useRouter();
  const data = Route.useLoaderData();
  const [page, setPage] = useState(data.landingUrl ?? "https://");
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const verified = Boolean(data.verifiedAt);
  const link = testLink(page, data.checkCode);
  const reported =
    openedAt !== null &&
    data.verifiedAt !== null &&
    new Date(data.verifiedAt).getTime() >= openedAt;
  const waiting = openedAt !== null && !reported;

  // After opening the test page, watch for the snippet's report for two minutes.
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(() => void router.invalidate(), 2500);
    const stop = setTimeout(() => setOpenedAt(null), 120_000);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [waiting, router]);

  const snippet = `<script async src="${data.appUrl}/v1/br.js"></script>`;
  const checkout = `// On your server, when you create the Stripe Checkout Session:
const clickId = cookies.get("br_click"); // set by the snippet

await stripe.checkout.sessions.create({
  mode: "subscription",
  customer,
  line_items,
  success_url,
  client_reference_id: clickId ?? undefined,
  subscription_data: { metadata: clickId ? { br_click_id: clickId } : {} },
});`;
  const signup = `// If you create Stripe customers at signup, tag them too,
// so every later payment is credited without a cookie:
await stripe.customers.create({
  email,
  metadata: clickId ? { br_click_id: clickId } : {},
});`;

  return (
    <>
      <PageHeader title={t("title")} description={t("subtitle")} />
      <div className="grid gap-4">
        <Card title={t("step1")}>
          <p className="mb-3 text-sm text-muted-foreground">{t("step1Hint")}</p>
          <CopyField value={snippet} />
        </Card>
        <Card title={t("step2")}>
          <p className="mb-3 text-sm text-muted-foreground">{t("step2Hint")}</p>
          <div className="grid gap-3">
            <CodeBlock code={checkout} />
            <CodeBlock code={signup} />
          </div>
        </Card>
        <Card title={t("step3")} actions={<StatusBadge state={verified ? "active" : "pending"} />}>
          <p className="mb-3 text-sm text-muted-foreground">{t("step3Hint")}</p>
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
                asChild={Boolean(link)}
                disabled={!link}
                onClick={() => setOpenedAt(Date.now() - 2000)}
              >
                {link ? (
                  <a href={link} target="_blank" rel="noreferrer">
                    {t("openTest")}
                  </a>
                ) : (
                  t("openTest")
                )}
              </Button>
            </div>
            <p role="status" data-testid="install-status" className="text-sm">
              {waiting
                ? t("waiting")
                : verified
                  ? t("verified", {
                      origin: data.verifiedOrigin ?? "",
                      date: formatDateTime(data.verifiedAt, locale, timeZone),
                    })
                  : t("notVerified")}
            </p>
          </div>
        </Card>
      </div>
    </>
  );
}
