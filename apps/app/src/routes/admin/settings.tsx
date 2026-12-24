import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { DISPLAY_CURRENCIES } from "@betterrewards/core";
import { useTranslations } from "use-intl";
import { AdminSettingsTabs } from "~/components/admin-sub-nav";
import { useHostingEnv } from "~/components/brand";
import { BrandLogoField } from "~/components/brand-logo-field";
import {
  Card,
  ConfirmButton,
  Field,
  nativeSelectClass,
  PageHeader,
  useAction,
} from "~/components/kit";
import { PayoutMinimumsField } from "~/components/payout-minimums-field";
import { TwoStepCard } from "~/components/two-step-card";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { addAdminFn, getSettingsFn, removeAdminFn, updateSettingsFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/settings")({
  loader: () => getSettingsFn(),
  component: SettingsPage,
});

function SettingsPage() {
  const t = useTranslations("settings");
  const tc = useTranslations("common");
  const tn = useTranslations("nav");
  const data = Route.useLoaderData();
  const hosting = useHostingEnv();
  const { run, pending } = useAction();
  const isOwner = data.viewerRole === "owner";
  const [businessName, setBusinessName] = useState(data.settings?.businessName ?? "");
  const [autoApprove, setAutoApprove] = useState(data.settings?.autoApprovePartners ?? false);
  const [requireProof, setRequireProof] = useState(data.settings?.requirePartnerProof ?? false);
  const [minimums, setMinimums] = useState<Record<string, number>>(
    data.settings?.payoutMinimums ?? {},
  );
  const [adminEmail, setAdminEmail] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState(data.settings?.websiteUrl ?? "");
  const [logoUrl, setLogoUrl] = useState(data.settings?.logoUrl ?? "");
  const [about, setAbout] = useState(data.settings?.about ?? "");
  const [contactEmail, setContactEmail] = useState(data.settings?.contactEmail ?? "");
  const [partnerTerms, setPartnerTerms] = useState(data.settings?.partnerTerms ?? "");
  const [payoutDay, setPayoutDay] = useState(String(data.settings?.payoutDay ?? ""));
  const [displayCurrency, setDisplayCurrency] = useState(data.settings?.displayCurrency ?? "");

  return (
    <>
      <PageHeader title={t("title")} description={isOwner ? undefined : t("ownerOnly")} />
      <AdminSettingsTabs />
      {hosting.manageUrl ? (
        <Card className="mb-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">{t("planAndBilling")}</h3>
              {data.hostingPlan ? (
                <p className="mt-1 text-sm text-muted-foreground">{data.hostingPlan}</p>
              ) : null}
            </div>
            <a
              href={hosting.manageUrl}
              className="text-sm font-medium underline underline-offset-4"
            >
              {t("managePlanAndBilling")}
            </a>
          </div>
        </Card>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void run(
                () =>
                  updateSettingsFn({
                    data: {
                      businessName,
                      websiteUrl: websiteUrl.trim() || null,
                      logoUrl: logoUrl.trim() || null,
                      about: about.trim() || null,
                      contactEmail: contactEmail.trim() || null,
                      partnerTerms: partnerTerms.trim() || null,
                      autoApprovePartners: autoApprove,
                      requirePartnerProof: requireProof,
                      payoutMinimums: minimums,
                      payoutDay: payoutDay ? Number(payoutDay) : null,
                      displayCurrency:
                        DISPLAY_CURRENCIES.find((code) => code === displayCurrency) ?? null,
                    },
                  }),
                tc("saved"),
              );
            }}
          >
            <div>
              <h3 className="text-sm font-semibold">{t("sectionBrand")}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">{t("sectionBrandHint")}</p>
            </div>
            <Field label={t("businessName")} htmlFor="settings-name">
              <Input
                id="settings-name"
                required
                maxLength={80}
                disabled={!isOwner}
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
              />
            </Field>
            <Field label={t("websiteUrl")} htmlFor="settings-website">
              <Input
                id="settings-website"
                type="url"
                maxLength={2048}
                disabled={!isOwner}
                placeholder="https://www.example.com"
                value={websiteUrl}
                onChange={(e) => setWebsiteUrl(e.target.value)}
              />
            </Field>
            <Field
              label={t("logo")}
              hint={t(hosting.customFavicon ? "logoHint" : "logoHintDefaultIcon")}
              htmlFor="settings-logo"
            >
              <BrandLogoField
                id="settings-logo"
                value={logoUrl}
                onChange={setLogoUrl}
                fallbackName={businessName}
                disabled={!isOwner}
              />
            </Field>
            <Field label={t("about")} hint={t("aboutHint")} htmlFor="settings-about">
              <Textarea
                id="settings-about"
                rows={3}
                maxLength={2000}
                disabled={!isOwner}
                value={about}
                onChange={(e) => setAbout(e.target.value)}
              />
            </Field>
            <Field
              label={t("contactEmail")}
              hint={t("contactEmailHint")}
              htmlFor="settings-contact"
            >
              <Input
                id="settings-contact"
                type="email"
                maxLength={254}
                disabled={!isOwner}
                placeholder="partners@example.com"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
              />
            </Field>
            <h3 className="border-t pt-4 text-sm font-semibold">{t("sectionApproval")}</h3>
            <Field label={t("partnerTerms")} hint={t("partnerTermsHint")} htmlFor="settings-terms">
              <Textarea
                id="settings-terms"
                rows={5}
                maxLength={20000}
                disabled={!isOwner}
                value={partnerTerms}
                onChange={(e) => setPartnerTerms(e.target.value)}
              />
            </Field>
            <Field
              label={t("displayCurrency")}
              hint={t("displayCurrencyHint")}
              htmlFor="settings-display-currency"
            >
              <select
                id="settings-display-currency"
                className={nativeSelectClass}
                disabled={!isOwner}
                value={displayCurrency}
                onChange={(e) => setDisplayCurrency(e.target.value)}
              >
                <option value="">{t("displayCurrencyNone")}</option>
                {DISPLAY_CURRENCIES.map((code) => (
                  <option key={code} value={code}>
                    {code.toUpperCase()}
                  </option>
                ))}
              </select>
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                disabled={!isOwner}
                checked={autoApprove}
                onChange={(e) => setAutoApprove(e.target.checked)}
              />
              {t("autoApprove")}
            </label>
            {autoApprove ? null : (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  disabled={!isOwner}
                  checked={requireProof}
                  onChange={(e) => setRequireProof(e.target.checked)}
                />
                <span>
                  {t("requireProof")}
                  <span className="block text-xs text-muted-foreground">
                    {t("requireProofHint")}
                  </span>
                </span>
              </label>
            )}
            <div className="border-t pt-4">
              <h3 className="text-sm font-semibold">{t("sectionPayouts")}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">{t("sectionPayoutsHint")}</p>
            </div>
            <Field label={t("payoutMinimums")} hint={t("payoutMinimumsHint")}>
              <PayoutMinimumsField value={minimums} onChange={setMinimums} disabled={!isOwner} />
            </Field>
            <Field label={t("payoutDay")} hint={t("payoutDayHint")} htmlFor="settings-payout-day">
              <select
                id="settings-payout-day"
                className={nativeSelectClass}
                disabled={!isOwner}
                value={payoutDay}
                onChange={(e) => setPayoutDay(e.target.value)}
              >
                <option value="">{t("payoutDayManual")}</option>
                {Array.from({ length: 28 }, (_, index) => index + 1).map((day) => (
                  <option key={day} value={day}>
                    {t("payoutDayOption", { day })}
                  </option>
                ))}
              </select>
            </Field>
            {/* Stays in view while scrolling the long form, and says what it covers. */}
            <div className="sticky bottom-0 -mx-5 -mb-5 flex items-center justify-between gap-3 rounded-b-[20px] border-t bg-card px-5 py-3">
              <span className="text-xs text-muted-foreground">{t("saveScope")}</span>
              <Button type="submit" loading={pending} disabled={!isOwner}>
                {t("saveSettings")}
              </Button>
            </div>
          </form>
        </Card>
        <div className="grid gap-4 self-start">
          <TwoStepCard status={data.twoStep} />
          <Card title={t("team")}>
            <p className="-mt-2 mb-4 text-sm text-muted-foreground">{t("teamHint")}</p>
            <ul className="mb-4 grid gap-2 text-sm">
              {data.team.map((member) => (
                <li key={member.id} className="flex items-center justify-between gap-2">
                  <span>
                    {member.email}{" "}
                    <span className="text-xs text-muted-foreground">
                      ({tn(`roles.${member.role === "owner" ? "owner" : "admin"}`)})
                    </span>
                  </span>
                  {isOwner && member.role === "admin" ? (
                    <ConfirmButton
                      label={t("remove")}
                      title={t("removeTitle", { email: member.email })}
                      description={t("removeHint")}
                      confirmLabel={t("removeConfirm", { email: member.email })}
                      variant="danger"
                      loading={pending}
                      onConfirm={() => void run(() => removeAdminFn({ data: { id: member.id } }))}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
            {isOwner ? (
              <form
                className="flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(() => addAdminFn({ data: { email: adminEmail } })).then(() =>
                    setAdminEmail(""),
                  );
                }}
              >
                <Input
                  type="email"
                  required
                  placeholder="teammate@example.com"
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                />
                <Button type="submit" variant="outline" loading={pending}>
                  {t("addAdmin")}
                </Button>
              </form>
            ) : null}
          </Card>
        </div>
      </div>
    </>
  );
}
