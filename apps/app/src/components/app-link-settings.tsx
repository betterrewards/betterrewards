import { Check, Minus, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { en } from "~/i18n/messages";
import { CopyField, Field, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import {
  type AppLinkSettings,
  normalizeAppStoreId,
  normalizeBundleId,
  normalizeFingerprint,
  normalizePackageName,
  normalizeScheme,
  normalizeTeamId,
  splitFingerprints,
} from "~/lib/app-links";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import type { AppStoreListing, StoreListing, StoreProblem } from "~/lib/store-listings";
import { refreshStoreInfoFn, saveAppLinksFn } from "~/server/fns/admin";

export type AppLinkSettingsData = {
  settings: AppLinkSettings;
  /** The app's App Store listing as last read (shown on iPhones and Android phones alike). */
  appStore: AppStoreListing | null;
  /** The bundle ID / package name of the store connections, offered when the field is empty. */
  suggested: { iosBundleId: string | null; androidPackageName: string | null };
  trackingDomain: string | null;
  trackingDomainVerified?: boolean;
  appUrl: string;
  canEdit: boolean;
};

type Draft = {
  iosTeamId: string;
  iosBundleId: string;
  appStoreId: string;
  androidPackageName: string;
  fingerprints: string;
  appUrlScheme: string;
};

const draftFrom = (data: AppLinkSettingsData): Draft => ({
  iosTeamId: data.settings.iosTeamId ?? "",
  iosBundleId: data.settings.iosBundleId ?? data.suggested.iosBundleId ?? "",
  appStoreId: data.settings.appStoreId ?? "",
  androidPackageName: data.settings.androidPackageName ?? data.suggested.androidPackageName ?? "",
  fingerprints: data.settings.androidCertFingerprints.join("\n"),
  appUrlScheme: data.settings.appUrlScheme ?? "",
});

/** True when the value is empty or valid, so a field is only flagged once something is wrong. */
const ok = (value: string, normalize: (value: string) => string | null) =>
  !value.trim() || normalize(value) !== null;

function Status(props: { ready: boolean; label: string; missing: string[] }) {
  const t = useTranslations("appLinks");
  return (
    <li className="flex items-start gap-2 text-xs">
      {props.ready ? (
        <Check className="mt-0.5 size-3.5 flex-none text-success-foreground" aria-hidden />
      ) : (
        <Minus className="mt-0.5 size-3.5 flex-none text-muted-foreground" aria-hidden />
      )}
      <span>
        {props.label}
        <span className="text-muted-foreground">
          {" · "}
          {props.ready ? t("ready") : t("needs", { fields: props.missing.join(", ") })}
        </span>
      </span>
    </li>
  );
}

type StoreErrorKey = keyof typeof en.appLinks.storeErrors;
const isStoreErrorKey = (code: string): code is StoreErrorKey =>
  Object.hasOwn(en.appLinks.storeErrors, code);

/** A store problem in the admin's language, with the store's own words as a tooltip. */
function useStoreProblem() {
  const t = useTranslations("appLinks");
  return (problem: StoreProblem) =>
    isStoreErrorKey(problem.code) ? t(`storeErrors.${problem.code}`) : t("storeErrors.failed");
}

function ListingRow(props: {
  label: string;
  listing: StoreListing | null;
  problem: StoreProblem | undefined;
  configured: boolean;
}) {
  const t = useTranslations("appLinks");
  const describe = useStoreProblem();
  return (
    <li className="flex min-w-0 items-center gap-3 text-xs">
      {props.listing?.iconUrl ? (
        <img
          src={props.listing.iconUrl}
          alt=""
          className="size-9 flex-none rounded-lg border object-cover"
        />
      ) : (
        <div className="size-9 flex-none rounded-lg border bg-muted" aria-hidden />
      )}
      <div className="min-w-0">
        <div className="font-medium">{props.label}</div>
        {props.listing ? (
          <div className="truncate text-muted-foreground">
            {[props.listing.name, props.listing.developer].filter(Boolean).join(" · ")}
            {props.listing.rating !== null ? ` · ★ ${props.listing.rating.toFixed(1)}` : ""}
          </div>
        ) : props.problem ? (
          <div className="text-destructive" title={props.problem.message}>
            {describe(props.problem)}
          </div>
        ) : (
          <div className="text-muted-foreground">
            {props.configured ? t("notRead") : t("noApp")}
          </div>
        )}
      </div>
    </li>
  );
}

/** What the stores said about the app, and a way to read them again. */
function FromTheStores(props: { data: AppLinkSettingsData }) {
  const t = useTranslations("appLinks");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const { run, pending } = useAction();
  const { appStore, settings } = props.data;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">{t("storeTitle")}</div>
        {props.data.canEdit ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={pending}
            onClick={() => void run(() => refreshStoreInfoFn())}
          >
            <RefreshCw className="size-3.5" aria-hidden />
            {t("refresh")}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">{t("storeHint")}</p>
      <ul className="m-0 grid list-none gap-2 p-0" data-testid="store-listings">
        <ListingRow
          label="App Store"
          listing={appStore?.listing ?? null}
          problem={appStore?.error ?? undefined}
          configured={Boolean(settings.appStoreId)}
        />
      </ul>
      {appStore?.syncedAt && settings.appStoreId ? (
        <p className="text-xs text-muted-foreground">
          {t("lastRead", { date: formatDateTime(appStore.syncedAt, locale, timeZone) })}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The owner's iOS / Android app for links on the short-link domain: what the Universal Links /
 * App Links files need, where phones without the app are sent, and what to add in the app.
 */
export function AppLinkSettingsPanel({
  data,
  onOpenShortLinks,
}: {
  data: AppLinkSettingsData;
  onOpenShortLinks?: () => void;
}) {
  const t = useTranslations("appLinks");
  const { run, pending } = useAction();
  const [draft, setDraft] = useState<Draft>(() => draftFrom(data));
  const [saved, setSaved] = useState(false);
  const set = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    setSaved(false);
  };

  const domain = data.trackingDomain;
  const example = `https://${domain ?? "go.example.com"}/alice`;
  if (!domain) {
    return (
      <div className="grid gap-3 text-sm">
        <p className="text-muted-foreground">{t("intro", { example })}</p>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-dashed p-3 text-xs">
          <span>{t("noDomain")}</span>
          {onOpenShortLinks ? (
            <Button type="button" size="sm" variant="outline" onClick={onOpenShortLinks}>
              {t("openShortLinks")}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  const fingerprintList = splitFingerprints(draft.fingerprints);
  const valid = {
    iosTeamId: ok(draft.iosTeamId, normalizeTeamId),
    iosBundleId: ok(draft.iosBundleId, normalizeBundleId),
    appStoreId: ok(draft.appStoreId, normalizeAppStoreId),
    androidPackageName: ok(draft.androidPackageName, normalizePackageName),
    fingerprints: fingerprintList.every((value) => normalizeFingerprint(value) !== null),
    appUrlScheme: ok(draft.appUrlScheme, normalizeScheme),
  };
  const allValid = Object.values(valid).every(Boolean);
  const hint = (key: keyof typeof valid, text: string) =>
    valid[key] ? text : `${t("invalid")} ${text}`;
  const prefilled = (key: "iosBundleId" | "androidPackageName") =>
    !data.settings[key] && Boolean(data.suggested[key]) && draft[key] === data.suggested[key];

  // Status reflects what is saved, since that is what the instance serves.
  const s = data.settings;
  const aasaUrl = `https://${domain}/.well-known/apple-app-site-association`;
  const assetLinksUrl = `https://${domain}/.well-known/assetlinks.json`;
  const expoConfig = `["@betterrewards/expo", {\n  "instanceUrl": "${data.appUrl}",\n  "trackingDomain": "${domain}"\n}]`;

  return (
    <div className="grid min-w-0 gap-4">
      <p className="text-sm text-muted-foreground">{t("intro", { example })}</p>

      {onOpenShortLinks ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
          <span>
            {data.trackingDomainVerified
              ? t("domainLive", { domain })
              : t("domainPending", { domain })}
          </span>
          <Button type="button" size="sm" variant="ghost" onClick={onOpenShortLinks}>
            {t("manageShortLinks")}
          </Button>
        </div>
      ) : null}

      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void run(() =>
            saveAppLinksFn({
              data: {
                iosTeamId: draft.iosTeamId.trim() || null,
                iosBundleId: draft.iosBundleId.trim() || null,
                appStoreId: draft.appStoreId.trim() || null,
                androidPackageName: draft.androidPackageName.trim() || null,
                androidCertFingerprints: fingerprintList,
                appUrlScheme: draft.appUrlScheme.trim() || null,
              },
            }),
          ).then((result) => {
            if (!result) return;
            setDraft(draftFrom({ ...data, settings: result }));
            setSaved(true);
          });
        }}
      >
        <fieldset className="grid gap-3" disabled={!data.canEdit}>
          <legend className="mb-3 text-sm font-semibold">{t("ios")}</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t("teamId")} hint={hint("iosTeamId", t("teamIdHint"))} htmlFor="al-team">
              <Input
                id="al-team"
                spellCheck={false}
                placeholder="ABCDE12345"
                value={draft.iosTeamId}
                aria-invalid={!valid.iosTeamId}
                onChange={(event) => set({ iosTeamId: event.target.value.toUpperCase() })}
              />
            </Field>
            <Field
              label={t("bundleId")}
              hint={
                prefilled("iosBundleId") ? t("prefilled") : hint("iosBundleId", t("bundleIdHint"))
              }
              htmlFor="al-bundle"
            >
              <Input
                id="al-bundle"
                spellCheck={false}
                placeholder="com.acme.app"
                value={draft.iosBundleId}
                aria-invalid={!valid.iosBundleId}
                onChange={(event) => set({ iosBundleId: event.target.value })}
              />
            </Field>
            <Field
              label={t("appStoreId")}
              hint={hint("appStoreId", t("appStoreIdHint"))}
              htmlFor="al-store"
            >
              <Input
                id="al-store"
                spellCheck={false}
                placeholder="1234567890"
                value={draft.appStoreId}
                aria-invalid={!valid.appStoreId}
                onChange={(event) => set({ appStoreId: event.target.value })}
              />
            </Field>
          </div>
        </fieldset>

        <fieldset className="grid gap-3" disabled={!data.canEdit}>
          <legend className="mb-3 text-sm font-semibold">{t("android")}</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field
              label={t("packageName")}
              hint={
                prefilled("androidPackageName")
                  ? t("prefilled")
                  : hint("androidPackageName", t("packageNameHint"))
              }
              htmlFor="al-package"
            >
              <Input
                id="al-package"
                spellCheck={false}
                placeholder="com.acme.app"
                value={draft.androidPackageName}
                aria-invalid={!valid.androidPackageName}
                onChange={(event) => set({ androidPackageName: event.target.value })}
              />
            </Field>
            <div className="sm:col-span-2">
              <Field
                label={t("fingerprints")}
                hint={hint("fingerprints", t("fingerprintsHint"))}
                htmlFor="al-fingerprints"
              >
                <Textarea
                  id="al-fingerprints"
                  rows={4}
                  spellCheck={false}
                  className="font-mono text-xs"
                  placeholder="14:6D:E9:83:C5:73:06:50:D8:EE:B9:95:2F:34:FC:64:16:A0:83:42:E6:1D:BE:A8:8A:04:96:B2:3F:CF:44:E5"
                  value={draft.fingerprints}
                  aria-invalid={!valid.fingerprints}
                  onChange={(event) => set({ fingerprints: event.target.value })}
                />
              </Field>
            </div>
          </div>
        </fieldset>

        <fieldset className="grid gap-3 sm:grid-cols-3" disabled={!data.canEdit}>
          <Field
            label={t("scheme")}
            hint={hint("appUrlScheme", t("schemeHint"))}
            htmlFor="al-scheme"
          >
            <Input
              id="al-scheme"
              spellCheck={false}
              placeholder="acme"
              value={draft.appUrlScheme}
              aria-invalid={!valid.appUrlScheme}
              onChange={(event) => set({ appUrlScheme: event.target.value })}
            />
          </Field>
        </fieldset>

        {data.canEdit ? (
          <div className="flex items-center gap-3">
            <Button type="submit" variant="outline" loading={pending} disabled={!allValid}>
              {t("save")}
            </Button>
            {saved ? (
              <span role="status" className="text-xs font-medium">
                {t("saved")}
              </span>
            ) : null}
          </div>
        ) : null}
      </form>

      <FromTheStores data={data} />

      <div className="grid gap-2 border-t pt-4 first:border-t-0 first:pt-0">
        <div className="text-sm font-medium">{t("statusTitle")}</div>
        <ul className="m-0 grid list-none gap-1.5 p-0" data-testid="app-link-status">
          <Status
            ready={Boolean(s.iosTeamId && s.iosBundleId)}
            label={t("iosInstalled")}
            missing={[t("teamId"), t("bundleId")]}
          />
          <Status
            ready={Boolean(s.appStoreId)}
            label={t("iosMissing")}
            missing={[t("appStoreId")]}
          />
          <Status
            ready={Boolean(s.androidPackageName && s.androidCertFingerprints.length > 0)}
            label={t("androidInstalled")}
            missing={[t("packageName"), t("fingerprints")]}
          />
          <Status
            ready={Boolean(s.androidPackageName)}
            label={t("androidMissing")}
            missing={[t("packageName")]}
          />
        </ul>
        <p className="text-xs text-muted-foreground">{t("programsNote")}</p>
      </div>

      <div className="grid gap-2 border-t pt-4 first:border-t-0 first:pt-0">
        <div className="text-sm font-medium">{t("filesTitle", { domain })}</div>
        <p className="text-xs text-muted-foreground">{t("filesHint")}</p>
        {[aasaUrl, assetLinksUrl].map((url) => (
          <div key={url} className="flex min-w-0 items-center gap-2">
            <div className="min-w-0 flex-1">
              <CopyField value={url} />
            </div>
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="text-xs font-medium underline underline-offset-2"
            >
              {t("open")}
            </a>
          </div>
        ))}
      </div>

      <div className="grid gap-2 border-t pt-4 first:border-t-0 first:pt-0">
        <div className="text-sm font-medium">{t("appTitle")}</div>
        <p className="text-xs text-muted-foreground">{t("expoHint")}</p>
        <pre className="w-0 max-w-full min-w-full overflow-x-auto rounded-md border bg-muted p-2.5 font-mono text-xs leading-relaxed">
          <code>{expoConfig}</code>
        </pre>
        <p className="text-xs text-muted-foreground">{t("nativeHint", { domain })}</p>
      </div>
    </div>
  );
}
