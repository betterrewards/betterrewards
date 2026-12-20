import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { AdminSettingsTabs } from "~/components/admin-sub-nav";
import {
  Card,
  ConfirmButton,
  CopyField,
  Empty,
  Field,
  nativeSelectClass,
  PageHeader,
  useAction,
} from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDateTime, useDisplayTimeZone } from "~/lib/format";
import { createApiTokenFn, getApiTokensFn, revokeApiTokenFn } from "~/server/fns/admin";

// Settings → API: the owner's Admin API tokens (server/api). A new token is shown once.

export const Route = createFileRoute("/admin/api")({
  loader: () => getApiTokensFn(),
  component: ApiTokensPage,
});

const EXPIRY_DAYS = [null, 30, 90, 365] as const;

function ApiTokensPage() {
  const t = useTranslations("apiTokens");
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const data = Route.useLoaderData();
  const { run, pending } = useAction();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>([...data.scopes]);
  const [expiresInDays, setExpiresInDays] = useState<number | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const scopeLabel = (scope: (typeof data.scopes)[number]) => t(`scopeLabels.${scope}`);

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("pageDescription")}
        actions={
          <a
            className="text-sm underline underline-offset-4"
            href="/api/v1/openapi.json"
            target="_blank"
            rel="noreferrer"
          >
            {t("docs")}
          </a>
        }
      />
      <AdminSettingsTabs />

      {created ? (
        <Card title={t("createdTitle")} className="mb-4">
          <p className="mb-3 text-sm text-muted-foreground">{t("createdHint")}</p>
          <CopyField value={created} />
          <div className="mt-3 flex justify-end">
            <Button size="sm" variant="outline" onClick={() => setCreated(null)}>
              {t("done")}
            </Button>
          </div>
        </Card>
      ) : null}

      <Card title={t("create")} className="mb-4">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() =>
              createApiTokenFn({
                data: {
                  name,
                  scopes: data.scopes.filter((scope) => scopes.includes(scope)),
                  expiresInDays,
                },
              }),
            ).then((result) => {
              if (!result) return;
              setCreated(result.token);
              setName("");
            });
          }}
        >
          <div className="grid gap-3 md:grid-cols-[2fr_1fr]">
            <Field label={t("name")}>
              <Input
                required
                maxLength={80}
                placeholder={t("namePlaceholder")}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field label={t("expires")}>
              <select
                className={nativeSelectClass}
                value={expiresInDays ?? ""}
                onChange={(e) => setExpiresInDays(e.target.value ? Number(e.target.value) : null)}
              >
                {EXPIRY_DAYS.map((days) => (
                  <option key={days ?? "never"} value={days ?? ""}>
                    {days ? t("days", { count: days }) : t("never")}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">{t("scopes")}</legend>
            {data.scopes.map((scope) => (
              <label key={scope} className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={scopes.includes(scope)}
                  onChange={(e) =>
                    setScopes(
                      e.target.checked
                        ? [...scopes, scope]
                        : scopes.filter((entry) => entry !== scope),
                    )
                  }
                />
                {scopeLabel(scope)}
                <code className="text-xs text-muted-foreground">{scope}</code>
              </label>
            ))}
          </fieldset>
          <div className="flex justify-end">
            <Button type="submit" loading={pending} disabled={scopes.length === 0}>
              {t("create")}
            </Button>
          </div>
        </form>
      </Card>

      <Card title={t("tokens")}>
        {data.operatorScopes ? (
          <p className="mb-3 text-sm text-muted-foreground">
            {t("operator", { scopes: data.operatorScopes.join(", ") })}
          </p>
        ) : null}
        {data.tokens.length === 0 ? (
          <Empty>{t("none")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("name")}</TableHead>
                <TableHead>{t("prefix")}</TableHead>
                <TableHead>{t("scopes")}</TableHead>
                <TableHead>{tc("created")}</TableHead>
                <TableHead>{t("lastUsed")}</TableHead>
                <TableHead>{t("expires")}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.tokens.map((token) => (
                <TableRow key={token.id}>
                  <TableCell className="font-medium">{token.name}</TableCell>
                  <TableCell className="font-mono text-xs">{token.prefix}…</TableCell>
                  <TableCell className="text-xs">{token.scopes.join(", ")}</TableCell>
                  <TableCell className="text-xs">
                    {formatDateTime(token.createdAt, locale, timeZone)}
                  </TableCell>
                  <TableCell className="text-xs">
                    {token.lastUsedAt
                      ? formatDateTime(token.lastUsedAt, locale, timeZone)
                      : t("neverUsed")}
                  </TableCell>
                  <TableCell className="text-xs">
                    {token.expiresAt
                      ? formatDateTime(token.expiresAt, locale, timeZone)
                      : t("never")}
                  </TableCell>
                  <TableCell className="text-right">
                    <ConfirmButton
                      label={t("revoke")}
                      title={t("revokeTitle", { name: token.name })}
                      description={t("revokeHint")}
                      confirmLabel={t("revokeConfirm", { name: token.name })}
                      variant="danger"
                      loading={pending}
                      onConfirm={() => void run(() => revokeApiTokenFn({ data: { id: token.id } }))}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </>
  );
}
