import { Check, Lock } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { CopyField, Field, StatusBadge, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import {
  CODE_PLACEHOLDER,
  MAX_LEGACY_PARAMS,
  parseShortLinkTemplate,
  redirectRules,
  REFERRAL_PARAM,
  shortLinkFor,
} from "~/lib/links";
import {
  addLegacyParamsFn,
  checkShortLinkFn,
  saveOutboundDomainsFn,
  saveShortLinkTemplateFn,
} from "~/server/fns/admin";
import type { ShortLinkCheck } from "~/server/services/link-settings";

export type LinkSettingsData = {
  legacyParams: string[];
  outboundDomains: string[];
  shortLinkTemplate: string | null;
  shortLinkVerifiedAt: Date | string | null;
  websiteUrl: string | null;
  canEdit: boolean;
};

function Code({ children }: { children: string }) {
  return (
    <pre className="w-0 max-w-full min-w-full overflow-x-auto rounded-md border bg-muted p-2.5 font-mono text-xs leading-relaxed">
      <code>{children}</code>
    </pre>
  );
}

/**
 * Parameters accepted for old links (append-only) and the custom short link, which is a
 * redirect rule on the owner's site that this page explains and checks.
 */
export function LinkSettings({
  data,
  section = "all",
  overriddenBy = null,
}: {
  data: LinkSettingsData;
  section?: "all" | "web" | "short";
  /** Verified short-link domain taking precedence over a custom redirect template. */
  overriddenBy?: string | null;
}) {
  const t = useTranslations("linkSettings");
  const provider = useTranslations("providers");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const { run, pending } = useAction();
  const [param, setParam] = useState("");
  const [justAdded, setJustAdded] = useState(false);
  const [template, setTemplate] = useState(data.shortLinkTemplate ?? "");
  const [check, setCheck] = useState<ShortLinkCheck | null>(null);
  const [outbound, setOutbound] = useState(data.outboundDomains.join(", "));
  const [outboundSaved, setOutboundSaved] = useState(false);

  const siteOrigin = (() => {
    try {
      return data.websiteUrl ? new URL(data.websiteUrl).origin : "https://your-site.com";
    } catch {
      return "https://your-site.com";
    }
  })();
  const example = `${siteOrigin}/r/alice`;
  const saved = data.shortLinkTemplate ? parseShortLinkTemplate(data.shortLinkTemplate) : null;
  const rules = saved ? redirectRules(saved) : null;
  const draftValid = !template.trim() || parseShortLinkTemplate(template) !== null;

  const checkMessage = (result: ShortLinkCheck) => {
    if (result.ok) return t("checkOk", { location: result.location });
    switch (result.reason) {
      case "not_configured":
        return t("checkNotConfigured");
      case "unreachable":
        return t("checkUnreachable");
      case "no_redirect":
        return t("checkNoRedirect", { status: result.status });
      default:
        return t("checkWrongTarget", { location: result.location });
    }
  };

  const showWeb = section === "all" || section === "web";
  const showShort = section === "all" || section === "short";

  return (
    <div className="grid min-w-0 gap-3">
      {showWeb ? (
        <>
          <div className="min-w-0 border-t pt-4 first:border-t-0 first:pt-0">
            <div className="mb-1 text-sm font-medium">{t("paramsTitle")}</div>
            <p className="mb-2 text-xs text-muted-foreground">{t("paramsHint")}</p>
            <ul className="m-0 mb-2 flex list-none flex-wrap gap-1.5 p-0">
              <li className="rounded border bg-muted px-2 py-0.5 font-mono text-xs">
                {REFERRAL_PARAM} <span className="text-muted-foreground">· {t("paramNew")}</span>
              </li>
              {data.legacyParams.map((name) => (
                <li
                  key={name}
                  className="flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-xs"
                >
                  <Lock className="size-3 text-muted-foreground" aria-hidden />
                  {name}
                </li>
              ))}
            </ul>
            {data.canEdit && data.legacyParams.length < MAX_LEGACY_PARAMS ? (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(() => addLegacyParamsFn({ data: { params: [param] } })).then(
                    (result) => {
                      if (!result) return;
                      setParam("");
                      setJustAdded(true);
                    },
                  );
                }}
              >
                <div className="w-40">
                  <Field label={t("paramLabel")} htmlFor="legacy-param">
                    <Input
                      id="legacy-param"
                      required
                      maxLength={32}
                      pattern="[a-z0-9][a-z0-9_\-]*"
                      placeholder="ref"
                      value={param}
                      onChange={(event) => setParam(event.target.value.toLowerCase())}
                    />
                  </Field>
                </div>
                <Button type="submit" variant="outline" loading={pending} disabled={!param.trim()}>
                  {t("addParam")}
                </Button>
              </form>
            ) : data.legacyParams.length >= MAX_LEGACY_PARAMS ? (
              <p className="text-xs text-muted-foreground">{t("paramsFull")}</p>
            ) : null}
            <p className="mt-2 text-xs text-muted-foreground">{t("paramsLocked")}</p>
            {justAdded ? (
              <p role="status" className="mt-2 text-xs font-medium">
                {t("paramsUpdateSnippet")}
              </p>
            ) : null}
          </div>

          <div className="min-w-0 border-t pt-4 first:border-t-0 first:pt-0">
            <div className="mb-1 text-sm font-medium">{t("outboundTitle")}</div>
            <p className="mb-2 text-xs text-muted-foreground">{t("outboundHint")}</p>
            {data.canEdit ? (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const list = outbound
                    .split(",")
                    .map((value) => value.trim())
                    .filter(Boolean);
                  void run(() => saveOutboundDomainsFn({ data: { domains: list } })).then(
                    (domains) => {
                      if (!domains) return;
                      setOutbound(domains.join(", "));
                      setOutboundSaved(true);
                    },
                  );
                }}
              >
                <div className="min-w-0 flex-1">
                  <Field label={t("outboundLabel")} htmlFor="outbound-domains">
                    <Input
                      id="outbound-domains"
                      spellCheck={false}
                      placeholder="app.example.io"
                      value={outbound}
                      onChange={(event) => {
                        setOutbound(event.target.value);
                        setOutboundSaved(false);
                      }}
                    />
                  </Field>
                </div>
                <Button type="submit" variant="outline" loading={pending}>
                  {t("save")}
                </Button>
              </form>
            ) : data.outboundDomains.length > 0 ? (
              <p className="font-mono text-xs">{data.outboundDomains.join(", ")}</p>
            ) : null}
            {outboundSaved ? (
              <p role="status" className="mt-2 text-xs font-medium">
                {t("outboundSaved")}
              </p>
            ) : null}
          </div>
        </>
      ) : null}

      {showShort ? (
        <div className="min-w-0 border-t pt-4 first:border-t-0 first:pt-0">
          {section === "all" ? (
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-sm font-medium">{t("shortTitle")}</span>
              {saved ? (
                <StatusBadge state={data.shortLinkVerifiedAt ? "active" : "pending"} />
              ) : null}
            </div>
          ) : saved ? (
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                {overriddenBy ? t("overriddenBy", { domain: overriddenBy }) : t("activeAsShort")}
              </span>
              <StatusBadge
                state={overriddenBy ? "paused" : data.shortLinkVerifiedAt ? "active" : "pending"}
              />
            </div>
          ) : null}
          <p className="mb-2 text-xs text-muted-foreground">{t("shortHint", { example })}</p>
          {data.canEdit ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                setCheck(null);
                void run(() =>
                  saveShortLinkTemplateFn({ data: { template: template.trim() || null } }),
                );
              }}
            >
              <Field label={t("templateLabel")} hint={t("templateHint")} htmlFor="short-template">
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id="short-template"
                    type="text"
                    spellCheck={false}
                    placeholder={`${siteOrigin}/r/${CODE_PLACEHOLDER}`}
                    value={template}
                    onChange={(event) => setTemplate(event.target.value)}
                    aria-invalid={!draftValid}
                    className="min-w-0 flex-1"
                  />
                  <Button type="submit" variant="outline" loading={pending} disabled={!draftValid}>
                    {t("save")}
                  </Button>
                  {data.shortLinkTemplate ? (
                    <Button
                      type="button"
                      variant="ghost"
                      loading={pending}
                      onClick={() => {
                        setTemplate("");
                        setCheck(null);
                        void run(() => saveShortLinkTemplateFn({ data: { template: null } }));
                      }}
                    >
                      {t("remove")}
                    </Button>
                  ) : null}
                </div>
              </Field>
            </form>
          ) : data.shortLinkTemplate ? (
            <CopyField value={data.shortLinkTemplate} />
          ) : null}

          {saved && rules && data.shortLinkTemplate ? (
            <div className="mt-3 grid gap-3">
              <p className="text-xs">
                {t("preview", { link: shortLinkFor(data.shortLinkTemplate, "alice") ?? "" })}
              </p>
              <div>
                <div className="text-xs font-medium">{t("rulesTitle")}</div>
                <p className="mb-2 text-xs text-muted-foreground">{t("rulesHint")}</p>
                <div className="grid gap-2">
                  <details className="rounded-md border p-2.5 text-xs" open>
                    <summary className="cursor-pointer font-medium">
                      {provider("cloudflare")}
                    </summary>
                    <p className="mt-2 text-muted-foreground">
                      {t("cloudflareSteps", {
                        request: rules.cloudflare.requestUrl,
                        target: rules.cloudflare.targetUrl,
                        host: rules.cloudflare.host,
                      })}
                    </p>
                    <div className="mt-2 grid gap-1.5">
                      <CopyField value={rules.cloudflare.requestUrl} />
                      <CopyField value={rules.cloudflare.targetUrl} />
                    </div>
                  </details>
                  <details className="rounded-md border p-2.5 text-xs">
                    <summary className="cursor-pointer font-medium">{provider("vercel")}</summary>
                    <p className="my-2 text-muted-foreground">{t("vercelSteps")}</p>
                    <Code>{rules.vercel}</Code>
                  </details>
                  <details className="rounded-md border p-2.5 text-xs">
                    <summary className="cursor-pointer font-medium">{provider("netlify")}</summary>
                    <p className="my-2 text-muted-foreground">{t("netlifySteps")}</p>
                    <Code>{rules.netlify}</Code>
                  </details>
                  <details className="rounded-md border p-2.5 text-xs">
                    <summary className="cursor-pointer font-medium">{provider("nginx")}</summary>
                    <p className="my-2 text-muted-foreground">{t("nginxSteps")}</p>
                    <Code>{rules.nginx}</Code>
                  </details>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">{t("channelNote")}</p>
              {data.canEdit ? (
                <div className="grid gap-2">
                  <div>
                    <Button
                      type="button"
                      variant="outline"
                      loading={pending}
                      onClick={() =>
                        void run(() => checkShortLinkFn()).then((result) => {
                          if (result) setCheck(result);
                        })
                      }
                    >
                      {t("check")}
                    </Button>
                  </div>
                  <p
                    role="status"
                    data-testid="short-link-status"
                    className="flex items-start gap-1.5 text-xs"
                  >
                    {check?.ok || (!check && data.shortLinkVerifiedAt) ? (
                      <Check
                        className="mt-0.5 size-3.5 flex-none text-success-foreground"
                        aria-hidden
                      />
                    ) : null}
                    {check
                      ? checkMessage(check)
                      : data.shortLinkVerifiedAt
                        ? t("verified", {
                            date: formatDateTime(data.shortLinkVerifiedAt, locale, timeZone),
                          })
                        : t("notVerified")}
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
