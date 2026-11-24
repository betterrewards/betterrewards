import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Card, Field, nativeSelectClass, PageHeader, useAction } from "~/components/kit";
import { PayoutMinimumsField } from "~/components/payout-minimums-field";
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
  const data = Route.useLoaderData();
  const { run, pending } = useAction();
  const isOwner = data.viewerRole === "owner";
  const [businessName, setBusinessName] = useState(data.settings?.businessName ?? "");
  const [autoApprove, setAutoApprove] = useState(data.settings?.autoApprovePartners ?? false);
  const [minimums, setMinimums] = useState<Record<string, number>>(
    data.settings?.payoutMinimums ?? {},
  );
  const [adminEmail, setAdminEmail] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState(data.settings?.websiteUrl ?? "");
  const [logoUrl, setLogoUrl] = useState(data.settings?.logoUrl ?? "");
  const [about, setAbout] = useState(data.settings?.about ?? "");
  const [partnerTerms, setPartnerTerms] = useState(data.settings?.partnerTerms ?? "");
  const [payoutDay, setPayoutDay] = useState(String(data.settings?.payoutDay ?? ""));

  return (
    <>
      <PageHeader title={t("title")} description={isOwner ? undefined : t("ownerOnly")} />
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
                      partnerTerms: partnerTerms.trim() || null,
                      autoApprovePartners: autoApprove,
                      payoutMinimums: minimums,
                      payoutDay: payoutDay ? Number(payoutDay) : null,
                    },
                  }),
                tc("save"),
              );
            }}
          >
            <Field label={t("businessName")}>
              <Input
                disabled={!isOwner}
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
              />
            </Field>
            <Field label={t("websiteUrl")} htmlFor="settings-website">
              <Input
                id="settings-website"
                type="url"
                disabled={!isOwner}
                placeholder="https://www.example.com"
                value={websiteUrl}
                onChange={(e) => setWebsiteUrl(e.target.value)}
              />
            </Field>
            <Field label={t("logoUrl")} hint={t("logoHint")} htmlFor="settings-logo">
              <Input
                id="settings-logo"
                type="url"
                disabled={!isOwner}
                placeholder="https://www.example.com/logo.png"
                value={logoUrl}
                onChange={(e) => setLogoUrl(e.target.value)}
              />
            </Field>
            <Field label={t("about")} hint={t("aboutHint")} htmlFor="settings-about">
              <Textarea
                id="settings-about"
                rows={3}
                maxLength={1000}
                disabled={!isOwner}
                value={about}
                onChange={(e) => setAbout(e.target.value)}
              />
            </Field>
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
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                disabled={!isOwner}
                checked={autoApprove}
                onChange={(e) => setAutoApprove(e.target.checked)}
              />
              {t("autoApprove")}
            </label>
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
            <div className="flex justify-end">
              <Button type="submit" disabled={!isOwner || pending}>
                {tc("save")}
              </Button>
            </div>
          </form>
        </Card>
        <Card title={t("team")}>
          <ul className="mb-4 grid gap-2 text-sm">
            {data.team.map((member) => (
              <li key={member.id} className="flex items-center justify-between gap-2">
                <span>
                  {member.email}{" "}
                  <span className="text-xs text-muted-foreground">({member.role})</span>
                </span>
                {isOwner && member.role === "admin" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => void run(() => removeAdminFn({ data: { id: member.id } }))}
                  >
                    {t("remove")}
                  </Button>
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
              <Button type="submit" variant="outline" disabled={pending}>
                {t("addAdmin")}
              </Button>
            </form>
          ) : null}
        </Card>
        <Card title={t("more")}>
          <ul className="m-0 grid list-none gap-1 p-0">
            {(["audit", "network"] as const).map((page) => (
              <li key={page}>
                <Link
                  to={page === "audit" ? "/admin/audit" : "/admin/network"}
                  className="flex items-center justify-between gap-3 rounded-lg p-2 text-sm hover:bg-secondary/60"
                >
                  <span>
                    <span className="block font-medium">{t(`morePages.${page}.label`)}</span>
                    <span className="block text-xs text-muted-foreground">
                      {t(`morePages.${page}.hint`)}
                    </span>
                  </span>
                  <ArrowRight className="size-4 flex-none text-muted-foreground" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
