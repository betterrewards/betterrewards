import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { useLocale, useTranslations } from "use-intl";
import {
  Card,
  Empty,
  Field,
  nativeSelectClass,
  PageHeader,
  StatusBadge,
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
import { formatDate } from "~/lib/format";
import { createPartnerFn, getPartners, setPartnerStatusFn } from "~/server/fns/admin";

const STATUSES = ["pending", "approved", "suspended", "rejected"] as const;

export const Route = createFileRoute("/admin/partners/")({
  validateSearch: z.object({ status: z.enum(STATUSES).optional() }),
  loaderDeps: ({ search }) => ({ status: search.status }),
  loader: ({ deps }) => getPartners({ data: { status: deps.status } }),
  component: PartnersPage,
});

function PartnersPage() {
  const t = useTranslations("partners");
  const tc = useTranslations("common");
  const ts = useTranslations("states");
  const locale = useLocale();
  const { partners, programs } = Route.useLoaderData();
  const { run, pending } = useAction();
  const [adding, setAdding] = useState(false);
  const activePrograms = programs.filter((program) => program.status === "active");
  const [form, setForm] = useState({
    name: "",
    email: "",
    externalId: "",
    programId: activePrograms[0]?.id ?? "",
    approve: true,
  });

  return (
    <>
      <PageHeader
        title={t("title")}
        actions={
          <Button
            onClick={() => setAdding((value) => !value)}
            disabled={activePrograms.length === 0}
          >
            {t("add")}
          </Button>
        }
      />
      {adding ? (
        <Card className="mb-4">
          <form
            className="grid gap-3 md:grid-cols-2"
            onSubmit={(event) => {
              event.preventDefault();
              void run(
                () =>
                  createPartnerFn({
                    data: { ...form, externalId: form.externalId.trim() || null },
                  }),
                t("add"),
              ).then((id) => {
                if (id) setAdding(false);
              });
            }}
          >
            <Field label={tc("name")} htmlFor="p-name">
              <Input
                id="p-name"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </Field>
            <Field label={tc("email")} htmlFor="p-email">
              <Input
                id="p-email"
                type="email"
                required
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </Field>
            <Field label={t("externalId")} htmlFor="p-ext">
              <Input
                id="p-ext"
                value={form.externalId}
                onChange={(e) => setForm({ ...form, externalId: e.target.value })}
              />
            </Field>
            <Field label={tc("program")} htmlFor="p-program">
              <select
                id="p-program"
                className={nativeSelectClass}
                value={form.programId}
                onChange={(e) => setForm({ ...form, programId: e.target.value })}
              >
                {activePrograms.map((program) => (
                  <option key={program.id} value={program.id}>
                    {program.name}
                  </option>
                ))}
              </select>
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.approve}
                onChange={(e) => setForm({ ...form, approve: e.target.checked })}
              />
              {t("approveNow")}
            </label>
            <div className="flex justify-end gap-2 md:col-span-2">
              <Button type="button" variant="outline" onClick={() => setAdding(false)}>
                {tc("cancel")}
              </Button>
              <Button type="submit" disabled={pending}>
                {tc("create")}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      <div className="mb-3 flex flex-wrap gap-2 text-sm">
        <Link
          to="/admin/partners"
          search={{}}
          className="rounded-md border px-3 py-1 data-[status=active]:bg-accent"
          activeOptions={{ includeSearch: true }}
        >
          {t("all")}
        </Link>
        {STATUSES.map((value) => (
          <Link
            key={value}
            to="/admin/partners"
            search={{ status: value }}
            className="rounded-md border px-3 py-1 data-[status=active]:bg-accent"
            activeOptions={{ includeSearch: true }}
          >
            {ts(value)}
          </Link>
        ))}
      </div>

      <Card>
        {partners.length === 0 ? (
          <Empty>{t("empty")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tc("partner")}</TableHead>
                <TableHead>{tc("program")}</TableHead>
                <TableHead>{t("code")}</TableHead>
                <TableHead className="text-right">{t("referrals")}</TableHead>
                <TableHead>{tc("status")}</TableHead>
                <TableHead>{tc("created")}</TableHead>
                <TableHead className="text-right">{tc("actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {partners.map((partner) => (
                <TableRow key={partner.id}>
                  <TableCell>
                    <Link
                      to="/admin/partners/$id"
                      params={{ id: partner.id }}
                      className="font-medium hover:underline"
                    >
                      {partner.name}
                    </Link>
                    <div className="text-xs text-muted-foreground">{partner.email}</div>
                  </TableCell>
                  <TableCell>{partner.programName}</TableCell>
                  <TableCell className="font-mono text-xs">
                    {partner.code ?? partner.requestedCode ?? "—"}
                    {!partner.code && partner.requestedCode ? (
                      <div className="font-sans text-muted-foreground">{t("requestedCode")}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{partner.referrals}</TableCell>
                  <TableCell>
                    <StatusBadge state={partner.status} />
                  </TableCell>
                  <TableCell>{formatDate(partner.createdAt, locale)}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      {partner.status !== "approved" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() =>
                            void run(() =>
                              setPartnerStatusFn({ data: { id: partner.id, status: "approved" } }),
                            )
                          }
                        >
                          {partner.status === "suspended" ? t("reinstate") : t("approve")}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() =>
                            void run(() =>
                              setPartnerStatusFn({ data: { id: partner.id, status: "suspended" } }),
                            )
                          }
                        >
                          {t("suspend")}
                        </Button>
                      )}
                      {partner.status === "pending" ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={pending}
                          onClick={() =>
                            void run(() =>
                              setPartnerStatusFn({ data: { id: partner.id, status: "rejected" } }),
                            )
                          }
                        >
                          {t("reject")}
                        </Button>
                      ) : null}
                    </div>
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
