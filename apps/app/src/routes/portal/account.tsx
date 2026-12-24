import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { Card, PageHeader, PromptButton, StatusBadge, useAction } from "~/components/kit";
import { PartnerProfileForm } from "~/components/partner-profile-form";
import { PayeeCard } from "~/components/portal";
import { TwoStepCard } from "~/components/two-step-card";
import { Button } from "~/components/ui/button";
import { authClient } from "~/lib/auth-client";
import { deleteAccountFn, getAccountFn, leaveProgramFn } from "~/server/fns/portal";

const ACCOUNT_TABS = ["profile", "payout", "security"] as const;
type AccountTab = (typeof ACCOUNT_TABS)[number];

export const Route = createFileRoute("/portal/account")({
  validateSearch: z.object({
    tab: z.enum(ACCOUNT_TABS).optional(),
  }),
  loader: () => getAccountFn(),
  component: AccountPage,
});

function AccountPage() {
  const t = useTranslations("account");
  const tc = useTranslations("common");
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const router = useRouter();
  const navigate = useNavigate({ from: Route.fullPath });
  const { run, pending } = useAction();
  const deleteWord = t("deleteWord");

  // Support legacy `#payout-method` hash links (e.g. from older emails) by switching to the payout tab.
  useEffect(() => {
    if (typeof window !== "undefined" && window.location.hash === "#payout-method" && !search.tab) {
      void navigate({ search: { tab: "payout" }, replace: true });
    }
  }, [navigate, search.tab]);

  const activeTab: AccountTab = search.tab ?? "profile";
  const approved = data.memberships.some((row) => row.status === "approved");

  return (
    <>
      <PageHeader title={t("title")} description={data.email} />
      <div
        role="tablist"
        aria-label={t("title")}
        className="mb-5 flex min-h-11 flex-wrap items-center gap-1.5 border-b pb-3 text-sm"
      >
        {ACCOUNT_TABS.map((tab) => {
          const selected = activeTab === tab;
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => void navigate({ search: { tab } })}
              className={`relative hit-44 inline-flex h-8 items-center rounded-lg px-3 py-1.5 font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
                selected
                  ? "bg-card font-medium text-foreground ring-1 ring-border"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground"
              }`}
            >
              {t(`tabs.${tab}`)}
              {tab === "payout" && !data.payee && data.owed ? (
                <span
                  className="ml-1.5 inline-block size-2 rounded-full bg-destructive align-middle"
                  aria-hidden
                />
              ) : null}
            </button>
          );
        })}
      </div>

      {activeTab === "profile" ? (
        <Card title={t("promotionProfile")}>
          {approved ? (
            <p className="-mt-2 mb-4 text-sm text-muted-foreground">{t("profileApprovedHint")}</p>
          ) : null}
          <PartnerProfileForm
            defaultName={data.name}
            initialProfile={data.profile}
            submitLabel={tc("save")}
            // Once approved nothing is under review: keep it editable without required fields.
            requireDetails={data.reviewRequired && !approved}
            requireProof={false}
          />
        </Card>
      ) : null}

      {activeTab === "payout" ? (
        <div id="payout-method" className="scroll-mt-20">
          <PayeeCard
            payee={data.payee}
            availableMethods={data.availablePayeeMethods}
            owed={data.owed}
            className="mt-0"
          />
        </div>
      ) : null}

      {activeTab === "security" ? (
        <div className="grid gap-4">
          <TwoStepCard status={data.twoStep} />
          <Card title={t("programs")}>
            <p className="mb-4 text-sm text-muted-foreground">{t("leaveHint")}</p>
            <ul className="grid gap-2">
              {data.memberships.map((row) => (
                <li
                  key={row.programId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
                >
                  <span className="min-w-0 font-medium">{row.programName}</span>
                  <span className="flex items-center gap-2">
                    {row.leftAt ? (
                      <span className="text-xs text-muted-foreground">{t("left")}</span>
                    ) : (
                      <>
                        <StatusBadge state={row.status} />
                        <PromptButton
                          label={t("leave")}
                          title={t("leaveTitle", { program: row.programName })}
                          description={t("leaveConfirm")}
                          confirmLabel={t("leaveConfirmLabel", { program: row.programName })}
                          fieldLabel={t("leaveReason")}
                          variant="danger"
                          loading={pending}
                          onConfirm={() =>
                            void run(() => leaveProgramFn({ data: { programId: row.programId } }))
                          }
                        />
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
          <Card title={t("yourData")}>
            <p className="mb-4 text-sm text-muted-foreground">{t("exportHint")}</p>
            <Button asChild variant="outline">
              <a href="/api/portal/export">{t("export")}</a>
            </Button>
          </Card>
          <Card title={t("delete")}>
            <p className="mb-4 text-sm text-muted-foreground">{t("deleteHint")}</p>
            <PromptButton
              label={t("delete")}
              title={t("deleteTitle")}
              description={t("deleteConfirm", { word: deleteWord })}
              fieldLabel={deleteWord}
              required
              variant="danger"
              loading={pending}
              onConfirm={(value) => {
                if (value.toLowerCase() !== deleteWord.toLowerCase()) return;
                void run(() => deleteAccountFn()).then((result) => {
                  if (!result?.ok) return;
                  void authClient
                    .signOut()
                    .then(() => router.navigate({ to: "/login", search: { signedOut: true } }));
                });
              }}
            />
          </Card>
        </div>
      ) : null}
    </>
  );
}
