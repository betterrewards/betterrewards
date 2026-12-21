import type { CommissionDuration, CommissionRule } from "@betterrewards/core";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { AdminPartnerTabs } from "~/components/admin-sub-nav";
import { CommissionTermsFields, type TermsDraft } from "~/components/commission-terms-fields";
import {
  Card,
  ConfirmButton,
  Empty,
  Field,
  nativeSelectClass,
  PageHeader,
  useAction,
} from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { formatCommissionRate } from "~/lib/format";
import {
  createPartnerGroupFn,
  deletePartnerGroupFn,
  getPartnerGroupsFn,
  updatePartnerGroupFn,
} from "~/server/fns/admin";

export const Route = createFileRoute("/admin/partners/groups")({
  loader: () => getPartnerGroupsFn(),
  component: GroupsPage,
});

type GroupsData = Awaited<ReturnType<typeof getPartnerGroupsFn>>;
type Group = GroupsData["groups"][number];

/** The terms a group member with no override of their own earns on. */
function TermsSummary({ rule }: { rule: CommissionRule }) {
  const tp = useTranslations("programs");
  const locale = useLocale();
  const duration: CommissionDuration = rule.duration;
  return (
    <dl className="grid gap-2 text-sm sm:grid-cols-3">
      <div>
        <dt className="text-xs font-medium text-muted-foreground">{tp("rate")}</dt>
        <dd className="mt-0.5 font-medium">{formatCommissionRate(rule.rate, locale)}</dd>
      </div>
      <div>
        <dt className="text-xs font-medium text-muted-foreground">{tp("duration")}</dt>
        <dd className="mt-0.5 font-medium">
          {duration.kind === "first_payment"
            ? tp("firstPayment")
            : duration.kind === "lifetime"
              ? tp("lifetime")
              : tp("monthsCount", { months: duration.months })}
        </dd>
      </div>
      <div>
        <dt className="text-xs font-medium text-muted-foreground">{tp("holdDays")}</dt>
        <dd className="mt-0.5 font-medium">{rule.holdDays}</dd>
      </div>
    </dl>
  );
}

/** The future-payments note that stands next to every terms save button on this page. */
function FuturePaymentsNote() {
  const t = useTranslations("partners");
  return <p className="text-xs text-muted-foreground">{t("futurePaymentsOnly")}</p>;
}

function CreateGroupForm(props: { programs: GroupsData["programs"] }) {
  const t = useTranslations("partners");
  const tc = useTranslations("common");
  const { run, pending } = useAction();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [programId, setProgramId] = useState(props.programs[0]?.id ?? "");
  const [draft, setDraft] = useState<TermsDraft | null>(null);
  const program = props.programs.find((row) => row.id === programId) ?? props.programs[0];

  if (!open) {
    return (
      <div className="flex justify-end">
        <Button
          variant="outline"
          disabled={props.programs.length === 0}
          onClick={() => setOpen(true)}
        >
          {t("newGroup")}
        </Button>
      </div>
    );
  }
  return (
    <Card className="mb-4">
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!draft || !program) return;
          void run(
            () =>
              createPartnerGroupFn({
                data: { programId: program.id, name: name.trim(), ...draft },
              }),
            tc("saved"),
          ).then((id) => {
            if (id) {
              setOpen(false);
              setName("");
            }
          });
        }}
      >
        <div className="grid gap-3 md:grid-cols-2">
          <Field label={t("groupName")} htmlFor="group-name" required>
            <Input
              id="group-name"
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          {props.programs.length > 1 ? (
            <Field label={tc("program")} htmlFor="group-program" required>
              <select
                id="group-program"
                className={nativeSelectClass}
                value={program?.id ?? ""}
                onChange={(e) => setProgramId(e.target.value)}
              >
                {props.programs.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">{t("groupTermsHint")}</p>
        {program ? (
          <CommissionTermsFields initial={null} inherited={program.terms} onDraft={setDraft} />
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FuturePaymentsNote />
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {tc("cancel")}
            </Button>
            <Button type="submit" loading={pending} disabled={!draft || !name.trim()}>
              {tc("save")}
            </Button>
          </div>
        </div>
      </form>
    </Card>
  );
}

function EditGroupForm(props: { group: Group; onDone: () => void }) {
  const t = useTranslations("partners");
  const tc = useTranslations("common");
  const { run, pending } = useAction();
  const [name, setName] = useState(props.group.name);
  const [draft, setDraft] = useState<TermsDraft | null>(null);
  const inputId = `group-name-${props.group.id}`;

  return (
    <form
      className="mt-4 grid gap-3 border-t pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!draft) return;
        void run(async () => {
          await updatePartnerGroupFn({
            data: { id: props.group.id, name: name.trim(), ...draft },
          });
          return true;
        }, tc("saved")).then((saved) => {
          if (saved) props.onDone();
        });
      }}
    >
      <Field label={t("groupName")} htmlFor={inputId} required>
        <Input
          id={inputId}
          required
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <p className="text-xs text-muted-foreground">{t("groupTermsHint")}</p>
      <CommissionTermsFields
        key={`${props.group.id}-${props.group.updatedAt.toISOString()}`}
        initial={props.group.override}
        inherited={props.group.program}
        onDraft={setDraft}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FuturePaymentsNote />
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={props.onDone}>
            {tc("cancel")}
          </Button>
          <Button type="submit" loading={pending} disabled={!draft || !name.trim()}>
            {tc("save")}
          </Button>
        </div>
      </div>
    </form>
  );
}

function GroupCard(props: { group: Group; showProgram: boolean }) {
  const t = useTranslations("partners");
  const tc = useTranslations("common");
  const { run, pending } = useAction();
  const [editing, setEditing] = useState(false);
  const { group } = props;
  return (
    <Card
      title={group.name}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setEditing((value) => !value)}>
            {t("editGroup")}
          </Button>
          <ConfirmButton
            label={t("deleteGroup")}
            title={t("deleteGroupTitle", { name: group.name })}
            description={t("deleteGroupHint", { count: group.memberCount })}
            confirmLabel={t("deleteGroupConfirm")}
            variant="danger"
            size="sm"
            loading={pending}
            onConfirm={() =>
              void run(() => deletePartnerGroupFn({ data: { id: group.id } }), tc("saved"))
            }
          />
        </div>
      }
    >
      <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
        {props.showProgram ? (
          <span>
            {tc("program")}:{" "}
            <span className="font-medium text-foreground">{group.programName}</span>
          </span>
        ) : null}
        <span>{t("groupMembers", { count: group.memberCount })}</span>
      </div>
      <TermsSummary rule={group.effective} />
      {editing ? <EditGroupForm group={group} onDone={() => setEditing(false)} /> : null}
    </Card>
  );
}

function GroupsPage() {
  const t = useTranslations("partners");
  const data = Route.useLoaderData();
  return (
    <>
      <PageHeader title={t("groupsTitle")} />
      <AdminPartnerTabs openRiskCount={data.openRiskHints} />
      <div className="mb-4">
        <CreateGroupForm programs={data.programs} />
      </div>
      {data.groups.length === 0 ? (
        <Card>
          <Empty>{t("groupsEmpty")}</Empty>
        </Card>
      ) : (
        <div className="grid gap-4">
          {data.groups.map((group) => (
            <GroupCard key={group.id} group={group} showProgram={data.programs.length > 1} />
          ))}
        </div>
      )}
    </>
  );
}
