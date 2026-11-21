import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { EntriesTable } from "~/components/entries-table";
import {
  Card,
  ClicksChart,
  CopyField,
  Empty,
  Money,
  Field,
  nativeSelectClass,
  PageHeader,
  Stat,
  StatusBadge,
  useAction,
} from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDate, formatMoney } from "~/lib/format";
import { getPortal, savePayeeFn } from "~/server/fns/portal";

const METHODS = ["paypal", "wise", "bank_transfer", "other"] as const;

export const Route = createFileRoute("/portal/")({
  validateSearch: z.object({ program: z.string().max(64).optional() }),
  loaderDeps: ({ search }) => ({ program: search.program }),
  loader: ({ deps }) => getPortal({ data: deps }).catch(() => null),
  component: PortalPage,
});

type PortalData = Awaited<ReturnType<typeof getPortal>>;

/** Switches between the account's programs. */
function ProgramSwitcher({ data }: { data: PortalData }) {
  const t = useTranslations("portal");
  const ts = useTranslations("states");
  const navigate = useNavigate({ from: Route.fullPath });
  if (data.memberships.length < 2) return null;
  return (
    <label className="flex items-center gap-2 text-sm">
      {t("program")}
      <select
        className={nativeSelectClass}
        value={data.program.id}
        onChange={(event) => void navigate({ search: { program: event.target.value } })}
      >
        {data.memberships.map((row) => (
          <option key={row.programId} value={row.programId}>
            {row.name} ({ts(row.status)})
          </option>
        ))}
      </select>
    </label>
  );
}

/** Payout method, shared by all the account's programs on this instance. */
function PayeeCard({ data }: { data: PortalData }) {
  const t = useTranslations("portal");
  const tc = useTranslations("common");
  const { run, pending } = useAction();
  const [method, setMethod] = useState<(typeof METHODS)[number]>(data.payee?.method ?? "paypal");
  const [details, setDetails] = useState(data.payee?.details ?? "");
  return (
    <Card title={t("payee")} className="mt-4">
      {!data.payee ? <p className="mb-3 text-sm text-destructive">{t("payeeMissing")}</p> : null}
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void run(() => savePayeeFn({ data: { method, details } }), tc("save"));
        }}
      >
        <Field label={t("payeeMethod")}>
          <select
            aria-label={t("payeeMethod")}
            className={nativeSelectClass}
            value={method}
            onChange={(event) =>
              setMethod(METHODS.find((value) => value === event.target.value) ?? "other")
            }
          >
            {METHODS.map((value) => (
              <option key={value} value={value}>
                {t(`methods.${value}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("payeeDetails")} hint={t("payeeHint")}>
          <Textarea
            aria-label={t("payeeDetails")}
            required
            minLength={3}
            maxLength={1000}
            rows={3}
            placeholder={t("payeeDetailsPlaceholder")}
            value={details}
            onChange={(event) => setDetails(event.target.value)}
          />
        </Field>
        <div className="flex justify-end">
          <Button type="submit" disabled={pending}>
            {tc("save")}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function PortalPage() {
  const t = useTranslations("portal");
  const tp = useTranslations("programs");
  const tc = useTranslations("common");
  const tn = useTranslations("nav");
  const locale = useLocale();
  const data = Route.useLoaderData();

  if (!data)
    return (
      <Card>
        <Empty>{t("noProfile")}</Empty>
      </Card>
    );
  if (!data.overview) {
    return (
      <>
        <PageHeader
          title={t("title")}
          description={data.program.name}
          actions={<ProgramSwitcher data={data} />}
        />
        <Card>
          <Empty>{data.partner.status === "rejected" ? t("rejected") : t("pendingReview")}</Empty>
        </Card>
        <PayeeCard data={data} />
      </>
    );
  }
  const { overview, program } = data;
  const rate =
    "rateType" in program && program.rateType === "percent"
      ? `${(program.rateBps ?? 0) / 100}%`
      : "rateAmount" in program
        ? formatMoney(program.rateAmount ?? 0, program.rateCurrency ?? "usd", locale)
        : "";

  return (
    <>
      <PageHeader
        title={t("title")}
        description={program.name}
        actions={<ProgramSwitcher data={data} />}
      />
      {data.partner.status === "suspended" ? (
        <div className="mb-4">
          <StatusBadge state="suspended" />
        </div>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label={t("clicks")} value={overview.clicks} />
        <Stat label={t("customers")} value={overview.referrals} />
        <Stat
          label={t("earnings")}
          value={
            overview.balances.length === 0
              ? "—"
              : overview.balances.map((b) => (
                  <div key={b.currency} className="text-base">
                    <Money amount={b.pending + b.approved + b.paid} currency={b.currency} />
                  </div>
                ))
          }
        />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title={t("yourLink")}>
          <div className="grid gap-2">
            {data.links ? <CopyField value={data.links.via} /> : <Empty>{tc("none")}</Empty>}
            {data.links?.short ? (
              <>
                <div className="text-xs text-muted-foreground">{t("shortLink")}</div>
                <CopyField value={data.links.short} />
              </>
            ) : null}
            {overview.promotionCodes
              .filter((p) => p.active)
              .map((promo) => (
                <div key={promo.code}>
                  <div className="text-xs text-muted-foreground">{t("promotionCode")}</div>
                  <CopyField value={promo.code} />
                </div>
              ))}
          </div>
        </Card>
        <Card title={t("terms")}>
          {"holdDays" in program ? (
            <ul className="grid gap-1 text-sm">
              <li>
                {tp("rate")}: {rate}
              </li>
              <li>
                {tp("duration")}:{" "}
                {program.durationKind === "first_payment"
                  ? tp("firstPayment")
                  : program.durationKind === "lifetime"
                    ? tp("lifetime")
                    : `${program.durationMonths} ${tp("months")}`}
              </li>
              <li className="text-muted-foreground">{t("holdNote", { days: program.holdDays })}</li>
            </ul>
          ) : null}
        </Card>
      </div>
      <Card title={tc("amount")} className="mt-4">
        <ClicksChart data={overview.daily} />
      </Card>
      <Card title={tn("commissions")} className="mt-4">
        <EntriesTable entries={data.entries} showPartner={false} />
      </Card>
      <Card title={t("payouts")} className="mt-4">
        {overview.payouts.length === 0 ? (
          <Empty>{t("noPayouts")}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tc("created")}</TableHead>
                <TableHead className="text-right">{tc("amount")}</TableHead>
                <TableHead>{tc("status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.payouts.map((payout) => (
                <TableRow key={payout.id}>
                  <TableCell>{formatDate(payout.paidAt ?? payout.createdAt, locale)}</TableCell>
                  <TableCell className="text-right">
                    <Money amount={payout.amount} currency={payout.currency} />
                  </TableCell>
                  <TableCell>
                    <StatusBadge state={payout.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
      <PayeeCard data={data} />
    </>
  );
}
