import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Card, Field, PageHeader, PromptButton, StatusBadge, useAction } from "~/components/kit";
import { PartnerProfileForm } from "~/components/partner-profile-form";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { authClient } from "~/lib/auth-client";
import { deleteAccountFn, getAccountFn, leaveProgramFn, renameFn } from "~/server/fns/portal";

export const Route = createFileRoute("/portal/account")({
  loader: () => getAccountFn(),
  component: AccountPage,
});

function AccountPage() {
  const t = useTranslations("account");
  const tc = useTranslations("common");
  const data = Route.useLoaderData();
  const router = useRouter();
  const { run, pending } = useAction();
  const [name, setName] = useState(data.name);
  const deleteWord = t("deleteWord");

  return (
    <>
      <PageHeader title={t("title")} description={data.email} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t("profile")}>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void run(() => renameFn({ data: { name } }), tc("save"));
            }}
          >
            <Field label={t("displayName")} hint={t("displayNameHint")} htmlFor="account-name">
              <Input
                id="account-name"
                required
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <div className="flex justify-end">
              <Button type="submit" disabled={pending}>
                {tc("save")}
              </Button>
            </div>
          </form>
        </Card>
        <Card title={t("yourData")}>
          <p className="mb-4 text-sm text-muted-foreground">{t("exportHint")}</p>
          <Button asChild variant="outline">
            <a href="/api/portal/export">{t("export")}</a>
          </Button>
        </Card>
      </div>
      <Card title={t("promotionProfile")} className="mt-4">
        <PartnerProfileForm
          defaultName={data.name}
          initialProfile={data.profile}
          submitLabel={tc("save")}
          requireDetails={data.reviewRequired}
          requireProof={false}
        />
      </Card>
      <Card title={t("programs")} className="mt-4">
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
                      fieldLabel={t("leaveReason")}
                      variant="ghost"
                      disabled={pending}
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
      <Card title={t("delete")} className="mt-4">
        <p className="mb-4 text-sm text-muted-foreground">{t("deleteHint")}</p>
        <PromptButton
          label={t("delete")}
          title={t("deleteTitle")}
          description={t("deleteConfirm", { word: deleteWord })}
          fieldLabel={deleteWord}
          required
          variant="outline"
          disabled={pending}
          onConfirm={(value) => {
            if (value.toLowerCase() !== deleteWord.toLowerCase()) return;
            void run(() => deleteAccountFn()).then((result) => {
              if (!result?.ok) return;
              void authClient.signOut().then(() => router.navigate({ to: "/login" }));
            });
          }}
        />
      </Card>
    </>
  );
}
