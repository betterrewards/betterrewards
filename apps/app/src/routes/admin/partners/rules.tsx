import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { AdminPartnerTabs } from "~/components/admin-sub-nav";
import { Card, Field, PageHeader, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { approvalSettings, PARTNER_APPROVALS } from "~/lib/partner-approval";
import { getApplicationRulesFn, updateSettingsFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/partners/rules")({
  loader: () => getApplicationRulesFn(),
  component: ApplicationRulesPage,
});

/** How people become partners: who lets them in, and what they agree to. The same for all programs. */
function ApplicationRulesPage() {
  const t = useTranslations("partners");
  const ts = useTranslations("settings");
  const tc = useTranslations("common");
  const tn = useTranslations("nav");
  const data = Route.useLoaderData();
  const { run, pending } = useAction();
  const [approval, setApproval] = useState(data.approval);
  const [partnerTerms, setPartnerTerms] = useState(data.partnerTerms ?? "");
  const [startEmails, setStartEmails] = useState(data.startEmails);
  const isOwner = data.viewerRole === "owner";
  return (
    <>
      <PageHeader
        title={tn("applicationRules")}
        description={isOwner ? t("rulesHint") : ts("ownerOnly")}
      />
      <AdminPartnerTabs openRiskCount={data.openRiskHints} />
      <Card className="max-w-2xl">
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            void run(
              () =>
                updateSettingsFn({
                  data: {
                    ...approvalSettings(approval),
                    partnerTerms: partnerTerms.trim() || null,
                    startEmails,
                  },
                }),
              tc("saved"),
            );
          }}
        >
          <fieldset className="grid gap-3" disabled={!isOwner}>
            <legend className="mb-2 text-sm font-medium">{t("approvalTitle")}</legend>
            {PARTNER_APPROVALS.map((value) => (
              <label key={value} className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="approval"
                  className="mt-1"
                  value={value}
                  checked={approval === value}
                  onChange={() => setApproval(value)}
                />
                <span>
                  {t(`approvals.${value}.label`)}
                  <span className="block text-xs text-muted-foreground">
                    {t(`approvals.${value}.hint`)}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <Field label={ts("partnerTerms")} hint={ts("partnerTermsHint")} htmlFor="partner-terms">
            <Textarea
              id="partner-terms"
              rows={8}
              maxLength={20000}
              disabled={!isOwner}
              value={partnerTerms}
              onChange={(event) => setPartnerTerms(event.target.value)}
            />
          </Field>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={startEmails}
              disabled={!isOwner}
              onChange={(event) => setStartEmails(event.target.checked)}
            />
            <span>
              {t("startEmails")}
              <span className="block text-xs text-muted-foreground">{t("startEmailsHint")}</span>
              {startEmails && !data.hasContactEmail ? (
                <span className="mt-1 block text-xs text-warning-foreground">
                  {t("startEmailsNoContact")}
                </span>
              ) : null}
            </span>
          </label>
          <div className="flex justify-end">
            <Button type="submit" loading={pending} disabled={!isOwner}>
              {tc("save")}
            </Button>
          </div>
        </form>
      </Card>
    </>
  );
}
