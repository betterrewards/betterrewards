import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Card, Field, PageHeader, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { addAdminFn, getSettingsFn, removeAdminFn, updateSettingsFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/settings")({
  loader: () => getSettingsFn(),
  component: SettingsPage,
});

function parseMinimums(value: string): Record<string, number> {
  const result: Record<string, number> = {};
  for (const pair of value.split(/[\s,]+/).filter(Boolean)) {
    const [currency, amount] = pair.split("=");
    if (currency && amount && /^[a-z]{3}$/i.test(currency) && /^\d+$/.test(amount)) {
      result[currency.toLowerCase()] = Number(amount);
    }
  }
  return result;
}

function SettingsPage() {
  const t = useTranslations("settings");
  const tc = useTranslations("common");
  const data = Route.useLoaderData();
  const { run, pending } = useAction();
  const isOwner = data.viewerRole === "owner";
  const [businessName, setBusinessName] = useState(data.settings?.businessName ?? "");
  const [autoApprove, setAutoApprove] = useState(data.settings?.autoApprovePartners ?? false);
  const [minimums, setMinimums] = useState(
    Object.entries(data.settings?.payoutMinimums ?? {})
      .map(([currency, amount]) => `${currency}=${amount}`)
      .join(", "),
  );
  const [adminEmail, setAdminEmail] = useState("");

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
                      autoApprovePartners: autoApprove,
                      payoutMinimums: parseMinimums(minimums),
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
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                disabled={!isOwner}
                checked={autoApprove}
                onChange={(e) => setAutoApprove(e.target.checked)}
              />
              {t("autoApprove")}
            </label>
            <Field label={t("payoutMinimums")}>
              <Input
                disabled={!isOwner}
                placeholder="usd=5000, eur=5000"
                value={minimums}
                onChange={(e) => setMinimums(e.target.value)}
              />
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
      </div>
    </>
  );
}
