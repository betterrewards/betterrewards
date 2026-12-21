import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { useLocale, useTranslations } from "use-intl";
import {
  Card,
  Empty,
  Field,
  ConfirmButton,
  FilterBar,
  filterChipClass,
  filterSelectClass,
  nativeSelectClass,
  PageHeader,
  PromptButton,
  StatusBadge,
  useAction,
} from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { AdminPartnerTabs } from "~/components/admin-sub-nav";
import { formatDate, useDisplayTimeZone } from "~/lib/format";
import {
  createPartnerFn,
  getPartners,
  invitePartnersFn,
  movePartnersFn,
  setPartnerStatusFn,
} from "~/server/fns/admin";

const STATUSES = ["pending", "approved", "suspended", "rejected"] as const;

export const Route = createFileRoute("/admin/partners/")({
  validateSearch: z.object({
    status: z.enum(STATUSES).optional(),
    program: z.string().max(64).optional(),
    group: z.string().max(64).optional(),
    q: z.string().max(120).optional(),
    invite: z.coerce.boolean().optional(),
  }),
  loaderDeps: ({ search }) => ({
    status: search.status,
    program: search.program,
    group: search.group,
    q: search.q,
  }),
  loader: ({ deps }) => getPartners({ data: deps }),
  component: PartnersPage,
});

function PartnersPage() {
  const t = useTranslations("partners");
  const ta = useTranslations("analytics");
  const tc = useTranslations("common");
  const ts = useTranslations("states");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const { partners, programs, groups, openRiskHints } = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { run, pending } = useAction();
  const [adding, setAdding] = useState(false);
  const [inviteOpen, setInviteOpen] = useState<boolean | null>(null);
  const inviting = inviteOpen ?? Boolean(search.invite);
  const [invite, setInvite] = useState({ programId: "", text: "" });
  const [inviteResult, setInviteResult] = useState<string | null>(null);
  const [queryInput, setQueryInput] = useState(search.q ?? "");
  const activePrograms = programs.filter((program) => program.status === "active");
  const [form, setForm] = useState({
    name: "",
    email: "",
    externalId: "",
    programId: activePrograms[0]?.id ?? "",
    approve: true,
  });
  // Selection never outlives the filtered list: partners leaving the page leave the selection.
  // Pruned during render when the visible list changes (the React docs pattern for deriving
  // state from props), so no invisible partner stays selected between renders.
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [chosenTarget, setMoveTarget] = useState("");
  const visibleKey = partners.map((partner) => partner.id).join(",");
  const [lastVisibleKey, setLastVisibleKey] = useState(visibleKey);
  if (visibleKey !== lastVisibleKey) {
    setLastVisibleKey(visibleKey);
    const visible = new Set(visibleKey ? visibleKey.split(",") : []);
    const next = new Set([...selected].filter((id) => visible.has(id)));
    if (next.size !== selected.size) setSelected(next);
  }
  const selectedRows = partners.filter((partner) => selected.has(partner.id));
  const selectedProgramIds = new Set(selectedRows.map((partner) => partner.programId));
  const mixedPrograms = selectedProgramIds.size > 1;
  const tooManySelected = selectedRows.length > 500;
  const groupsForSelection = mixedPrograms
    ? []
    : groups.filter((group) => group.programId === [...selectedProgramIds][0]);
  // A group chosen for an earlier selection may not fit this one: then nothing is chosen.
  const moveTarget =
    chosenTarget === "none" || groupsForSelection.some((group) => group.id === chosenTarget)
      ? chosenTarget
      : "";

  function togglePartner(id: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function toggleAllVisible(checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const partner of partners) {
        if (checked) next.add(partner.id);
        else next.delete(partner.id);
      }
      return next;
    });
  }

  function moveSelected() {
    void run(
      () =>
        movePartnersFn({
          data: {
            partnerIds: selectedRows.map((partner) => partner.id),
            groupId: moveTarget === "none" ? null : moveTarget,
          },
        }),
      tc("saved"),
    ).then((result) => {
      if (result) {
        setSelected(new Set());
        setMoveTarget("");
      }
    });
  }

  function closeInvite() {
    setInviteOpen(false);
    if (search.invite) {
      void navigate({ search: (prev) => ({ ...prev, invite: undefined }), replace: true });
    }
  }

  return (
    <>
      <PageHeader
        title={t("title")}
        actions={
          <>
            <Button asChild variant="outline" disabled={activePrograms.length === 0}>
              <Link to="/admin/partners/import">{t("import")}</Link>
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                if (inviting) closeInvite();
                else setInviteOpen(true);
                setInviteResult(null);
              }}
              disabled={activePrograms.length === 0}
            >
              {t("invite")}
            </Button>
            <Button
              variant={adding || inviting ? "outline" : "default"}
              onClick={() => setAdding((value) => !value)}
              disabled={activePrograms.length === 0}
            >
              {t("add")}
            </Button>
          </>
        }
      />
      <AdminPartnerTabs openRiskCount={openRiskHints} />
      {inviting ? (
        <Card className="mb-4" title={t("inviteTitle")}>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const programId = invite.programId || activePrograms[0]?.id || "";
              void run(() => invitePartnersFn({ data: { programId, text: invite.text } })).then(
                (result) => {
                  if (!result) return;
                  setInviteResult(
                    t("inviteResult", {
                      invited: result.invited,
                      members: result.alreadyMembers,
                      invalid: result.invalid.length,
                    }),
                  );
                  setInvite({ ...invite, text: result.invalid.join("\n") });
                },
              );
            }}
          >
            <Field label={tc("program")} htmlFor="invite-program">
              <select
                id="invite-program"
                className={nativeSelectClass}
                value={invite.programId || activePrograms[0]?.id || ""}
                onChange={(e) => setInvite({ ...invite, programId: e.target.value })}
              >
                {activePrograms.map((program) => (
                  <option key={program.id} value={program.id}>
                    {program.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t("inviteLines")} hint={t("inviteHint")} htmlFor="invite-lines">
              <Textarea
                id="invite-lines"
                required
                rows={5}
                placeholder={"Ada Lovelace, ada@example.com\ngrace@example.com"}
                value={invite.text}
                onChange={(e) => setInvite({ ...invite, text: e.target.value })}
              />
            </Field>
            {inviteResult ? (
              <p role="status" className="text-sm">
                {inviteResult}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={closeInvite}>
                {tc("cancel")}
              </Button>
              <Button type="submit" loading={pending}>
                {t("sendInvites")}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}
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
              <Button type="submit" loading={pending}>
                {tc("create")}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      <FilterBar className="justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <Link
            to="/admin/partners"
            search={{ program: search.program, group: search.group, q: search.q }}
            className={filterChipClass}
            activeOptions={{ includeSearch: true }}
          >
            {t("all")}
          </Link>
          {STATUSES.map((value) => (
            <Link
              key={value}
              to="/admin/partners"
              search={{ status: value, program: search.program, group: search.group, q: search.q }}
              className={filterChipClass}
              activeOptions={{ includeSearch: true }}
            >
              {ts(value)}
            </Link>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {programs.length > 1 ? (
            <select
              aria-label={ta("program")}
              className={filterSelectClass}
              value={search.program ?? ""}
              onChange={(event) =>
                void navigate({
                  search: {
                    status: search.status,
                    program: event.target.value || undefined,
                    // A group belongs to one program: drop it when it is not in the new one.
                    group:
                      !event.target.value ||
                      search.group === "none" ||
                      groups.some(
                        (group) =>
                          group.id === search.group && group.programId === event.target.value,
                      )
                        ? search.group
                        : undefined,
                    q: search.q,
                  },
                })
              }
            >
              <option value="">{ta("allPrograms")}</option>
              {programs.map((program) => (
                <option key={program.id} value={program.id}>
                  {program.name}
                </option>
              ))}
            </select>
          ) : null}
          {groups.length > 0 ? (
            <select
              aria-label={t("group")}
              className={filterSelectClass}
              value={search.group ?? ""}
              onChange={(event) =>
                void navigate({
                  search: {
                    status: search.status,
                    program: search.program,
                    group: event.target.value || undefined,
                    q: search.q,
                  },
                })
              }
            >
              <option value="">{t("allGroups")}</option>
              <option value="none">{t("noGroup")}</option>
              {groups
                .filter((group) => !search.program || group.programId === search.program)
                .map((group) => (
                  <option key={group.id} value={group.id}>
                    {programs.length > 1 ? `${group.programName} · ${group.name}` : group.name}
                  </option>
                ))}
            </select>
          ) : null}
          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              void navigate({
                search: {
                  status: search.status,
                  program: search.program,
                  group: search.group,
                  q: queryInput.trim() || undefined,
                },
              });
            }}
          >
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                type="search"
                aria-label={t("searchPlaceholder")}
                placeholder={t("searchPlaceholder")}
                className="w-56 pl-8"
                value={queryInput}
                onChange={(event) => setQueryInput(event.target.value)}
              />
            </div>
            <Button type="submit" size="sm" variant="outline">
              {tc("search")}
            </Button>
          </form>
        </div>
      </FilterBar>

      {selectedRows.length > 0 ? (
        <div className="mb-4 grid gap-2 rounded-xl border bg-card px-4 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">
              {t("selectedCount", { count: selectedRows.length })}
            </span>
            <select
              aria-label={t("moveToGroup")}
              className={filterSelectClass}
              value={moveTarget}
              disabled={mixedPrograms}
              onChange={(event) => setMoveTarget(event.target.value)}
            >
              <option value="">{t("chooseGroup")}</option>
              <option value="none">{t("noGroup")}</option>
              {groupsForSelection.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              loading={pending}
              disabled={!moveTarget || mixedPrograms || tooManySelected}
              onClick={moveSelected}
            >
              {t("moveToGroup")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSelected(new Set());
                setMoveTarget("");
              }}
            >
              {t("clearSelection")}
            </Button>
          </div>
          {mixedPrograms ? (
            <p className="text-xs text-muted-foreground">{t("differentPrograms")}</p>
          ) : null}
          {tooManySelected ? (
            <p className="text-xs text-muted-foreground">{t("moveTooMany")}</p>
          ) : null}
        </div>
      ) : null}

      <Card>
        {partners.length === 0 ? (
          <Empty>
            {search.q || search.program || search.status || search.group
              ? t("noMatches")
              : t("empty")}
          </Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <input
                    type="checkbox"
                    aria-label={t("selectAll")}
                    checked={partners.length > 0 && selectedRows.length === partners.length}
                    onChange={(event) => toggleAllVisible(event.target.checked)}
                  />
                </TableHead>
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
                    <input
                      type="checkbox"
                      aria-label={t("selectPartner", { name: partner.name })}
                      checked={selected.has(partner.id)}
                      onChange={(event) => togglePartner(partner.id, event.target.checked)}
                    />
                  </TableCell>
                  <TableCell>
                    <Link
                      to="/admin/partners/$id"
                      params={{ id: partner.id }}
                      className="font-medium hover:underline"
                    >
                      {partner.name}
                    </Link>
                    <div className="text-xs text-muted-foreground">
                      {partner.email}
                      {partner.source ? (
                        <span
                          className="ml-1.5 rounded border px-1.5 py-px font-mono text-xs"
                          title={t("sourceHint")}
                        >
                          {t("via", { source: partner.source })}
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    {partner.programName}
                    {partner.groupName ? (
                      <div className="text-xs text-muted-foreground">{partner.groupName}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {partner.code ?? partner.requestedCode ?? "—"}
                    {!partner.code && partner.requestedCode ? (
                      <div className="font-sans text-muted-foreground">{t("requestedCode")}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{partner.referrals}</TableCell>
                  <TableCell>
                    <StatusBadge state={partner.status} />
                    {partner.leftAt ? (
                      <div className="mt-1 text-xs text-muted-foreground">{t("leftProgram")}</div>
                    ) : null}
                  </TableCell>
                  <TableCell>{formatDate(partner.createdAt, locale, timeZone)}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      {partner.leftAt ? null : partner.status !== "approved" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          loading={pending}
                          onClick={() =>
                            void run(() =>
                              setPartnerStatusFn({ data: { id: partner.id, status: "approved" } }),
                            )
                          }
                        >
                          {partner.status === "suspended" ? t("reinstate") : t("approve")}
                        </Button>
                      ) : (
                        <ConfirmButton
                          label={t("suspend")}
                          title={t("suspendTitle", { name: partner.name })}
                          description={t("suspendHint")}
                          confirmLabel={t("suspendConfirm", { name: partner.name })}
                          variant="danger"
                          loading={pending}
                          onConfirm={() =>
                            void run(() =>
                              setPartnerStatusFn({ data: { id: partner.id, status: "suspended" } }),
                            )
                          }
                        />
                      )}
                      {partner.status === "pending" ? (
                        <PromptButton
                          label={t("reject")}
                          title={t("rejectTitle", { name: partner.name })}
                          description={t("rejectHint")}
                          confirmLabel={t("rejectTitle", { name: partner.name })}
                          fieldLabel={t("rejectReason")}
                          variant="danger"
                          loading={pending}
                          onConfirm={(reason) =>
                            void run(() =>
                              setPartnerStatusFn({
                                data: {
                                  id: partner.id,
                                  status: "rejected",
                                  reason: reason || null,
                                },
                              }),
                            )
                          }
                        />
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
