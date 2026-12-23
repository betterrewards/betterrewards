import { Check, ExternalLink } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useHostingEnv } from "~/components/brand";
import { ConfirmButton, CopyField, Field, StatusBadge, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import { normalizeTrackingDomain } from "~/lib/links";
import { saveTrackingDomainFn, verifyTrackingDomainFn } from "~/server/fns/admin";
import type { DomainShortcut } from "~/server/runtime";
import type { TrackingDomainData } from "~/server/services/tracking-domain";

export type TrackingDomainSettingsData = TrackingDomainData & {
  appUrl: string;
  canEdit: boolean;
  /** False on a hosted instance whose host cannot connect domains. */
  available: boolean;
};

const RECORD_TYPE = "CNAME";

/** What the domain itself answers, read by this browser; null when it does not (yet). */
async function readToken(domain: string): Promise<string | null> {
  try {
    const response = await fetch(`https://${domain}/_br/check`, {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok ? (await response.text()).slice(0, 200) : null;
  } catch {
    return null;
  }
}

/** Opens the owner's DNS provider in a new tab, so that the check stays here to come back to. */
function Shortcut({ shortcut }: { shortcut: DomainShortcut }) {
  const t = useTranslations("trackingDomain");
  const { provider, url, automatic } = shortcut;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button asChild variant={automatic ? "default" : "outline"}>
        <a href={url} target="_blank" rel="noreferrer">
          {t(automatic ? "shortcutAdd" : "shortcutOpen", { provider })}
          <ExternalLink aria-hidden />
        </a>
      </Button>
      <p className="min-w-0 flex-1 basis-60 text-xs text-muted-foreground">
        {t(automatic ? "shortcutAddHint" : "shortcutOpenHint", { provider })}
      </p>
    </div>
  );
}

/** The owner's domain for partners' short links: save it, point it here, check it. */
export function TrackingDomainSettings({ data }: { data: TrackingDomainSettingsData }) {
  const t = useTranslations("trackingDomain");
  const { managed } = useHostingEnv();
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const { run, pending } = useAction();
  const [draft, setDraft] = useState(data.domain ?? "");
  const [failed, setFailed] = useState(false);

  const { domain, setup } = data;
  const intro = (
    <p className="text-sm text-muted-foreground">
      {t("intro", { example: `https://${domain ?? "go.example.com"}/alice` })}
    </p>
  );
  if (data.fromEnvironment && domain) {
    return (
      <div className="grid min-w-0 gap-3">
        {intro}
        <CopyField value={domain} />
        <p className="text-xs text-muted-foreground">{t("fromEnvironment")}</p>
      </div>
    );
  }
  if (!data.available) {
    return (
      <div className="grid gap-3">
        {intro}
        <p className="rounded-md border border-dashed p-3 text-xs">{t("unavailable")}</p>
      </div>
    );
  }

  const normalized = normalizeTrackingDomain(draft);
  const save = (next: string | null) => {
    setFailed(false);
    void run(() => saveTrackingDomainFn({ data: { domain: next } })).then((result) => {
      if (result) setDraft(next ?? "");
    });
  };
  const check = (current: string) => {
    setFailed(false);
    void run(async () => {
      const token = await readToken(current);
      return token ? verifyTrackingDomainFn({ data: { domain: current, token } }) : { ok: false };
    }).then((result) => {
      if (result) setFailed(!result.ok);
    });
  };

  return (
    <div className="grid min-w-0 gap-4">
      {intro}
      {data.canEdit ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (normalized) save(normalized);
          }}
        >
          <Field label={t("label")} hint={t("hint")} htmlFor="tracking-domain">
            <div className="flex gap-2">
              <Input
                id="tracking-domain"
                spellCheck={false}
                autoCapitalize="none"
                placeholder="go.example.com"
                value={draft}
                aria-invalid={Boolean(draft.trim()) && !normalized}
                // Partners' links are on the saved domain: it is removed first, knowingly.
                disabled={Boolean(domain)}
                onChange={(event) => setDraft(event.target.value)}
              />
              {domain ? (
                <ConfirmButton
                  size="default"
                  variant="outline"
                  label={t("remove")}
                  title={t("removeTitle", { domain })}
                  description={t(data.verifiedAt ? "removeLive" : "removeHint")}
                  confirmLabel={t("remove")}
                  loading={pending}
                  onConfirm={() => save(null)}
                />
              ) : (
                <Button type="submit" variant="outline" loading={pending} disabled={!normalized}>
                  {t("save")}
                </Button>
              )}
            </div>
          </Field>
        </form>
      ) : domain ? (
        <CopyField value={domain} />
      ) : null}

      {domain ? (
        <div className="grid min-w-0 gap-3 border-t pt-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">
              {data.verifiedAt ? t("liveTitle") : t("pointTitle", { domain })}
            </span>
            <StatusBadge state={data.verifiedAt ? "active" : "pending"} />
          </div>
          {data.verifiedAt ? null : setup ? (
            <>
              {setup.shortcut?.automatic ? <Shortcut shortcut={setup.shortcut} /> : null}
              <p className="text-xs text-muted-foreground">
                {t(setup.shortcut?.automatic ? "pointYourself" : "pointManaged")}
              </p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-xs">
                <dt className="text-muted-foreground">{t("recordType")}</dt>
                <dd className="font-mono">{RECORD_TYPE}</dd>
                <dt className="text-muted-foreground">{t("recordName")}</dt>
                <dd>
                  <CopyField value={domain} />
                </dd>
                <dt className="text-muted-foreground">{t("recordValue")}</dt>
                <dd>
                  <CopyField value={setup.target} />
                </dd>
              </dl>
              {setup.shortcut && !setup.shortcut.automatic ? (
                <Shortcut shortcut={setup.shortcut} />
              ) : null}
              {setup.problem ? (
                <p className="text-xs text-muted-foreground">
                  {t("problem", { problem: setup.problem })}
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              {managed ? t("setupUnknown") : t("pointSelf", { appUrl: data.appUrl })}
            </p>
          )}
          {data.canEdit ? (
            <div>
              <Button
                type="button"
                variant="outline"
                loading={pending}
                onClick={() => check(domain)}
              >
                {t("check")}
              </Button>
            </div>
          ) : null}
          <p role="status" data-testid="tracking-domain-status" className="flex gap-1.5 text-xs">
            {failed ? (
              t("checkFailed", { domain })
            ) : data.verifiedAt ? (
              <>
                <Check className="mt-0.5 size-3.5 flex-none text-success-foreground" aria-hidden />
                {t("verified", { date: formatDateTime(data.verifiedAt, locale, timeZone) })}
              </>
            ) : (
              t("notVerified")
            )}
          </p>
        </div>
      ) : null}
    </div>
  );
}
