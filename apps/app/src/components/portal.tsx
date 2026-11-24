import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Card, Field, nativeSelectClass, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import type { getPortal } from "~/server/fns/portal";
import { savePayeeFn } from "~/server/fns/portal";

/** The portal pages; the program switcher keeps the page you are on. */
export const PORTAL_ROUTES = [
  "/portal",
  "/portal/links",
  "/portal/analytics",
  "/portal/payouts",
] as const;
export type PortalRoute = (typeof PORTAL_ROUTES)[number];

type PortalData = Awaited<ReturnType<typeof getPortal>>;

/** Switches between the account's programs, staying on the current portal page. */
export function ProgramSwitcher({ data, to }: { data: PortalData; to: PortalRoute }) {
  const t = useTranslations("portal");
  const ts = useTranslations("states");
  const navigate = useNavigate();
  if (data.memberships.length < 2) return null;
  return (
    <label className="flex items-center gap-2 text-sm">
      {t("program")}
      <select
        className={nativeSelectClass}
        value={data.program.id}
        onChange={(event) => void navigate({ to, search: { program: event.target.value } })}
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

const METHODS = ["paypal", "wise", "bank_transfer", "other"] as const;
export type PayeeMethodOption = (typeof METHODS)[number];

/** Shared payout method & structured details fields (email input for PayPal/Wise, textarea for bank/other). */
export function PayeeMethodFields(props: {
  method: PayeeMethodOption;
  onMethodChange: (next: PayeeMethodOption) => void;
  details: string;
  onDetailsChange: (next: string) => void;
  legalName: string;
  onLegalNameChange: (next: string) => void;
  taxId: string;
  onTaxIdChange: (next: string) => void;
  idPrefix: string;
}) {
  const t = useTranslations("portal");
  const isEmailMethod = props.method === "paypal" || props.method === "wise";
  const detailsLabel = isEmailMethod
    ? t("payeeEmailLabel", { method: t(`methods.${props.method}`) })
    : t("payeeDetails");
  const detailsPlaceholder = isEmailMethod
    ? t("payeeEmailPlaceholder")
    : props.method === "bank_transfer"
      ? t("payeeBankPlaceholder")
      : t("payeeOtherPlaceholder");

  return (
    <>
      <Field label={t("payeeMethod")} htmlFor={`${props.idPrefix}-method`}>
        <select
          id={`${props.idPrefix}-method`}
          aria-label={t("payeeMethod")}
          className={nativeSelectClass}
          value={props.method}
          onChange={(event) =>
            props.onMethodChange(METHODS.find((value) => value === event.target.value) ?? "other")
          }
        >
          {METHODS.map((value) => (
            <option key={value} value={value}>
              {t(`methods.${value}`)}
            </option>
          ))}
        </select>
      </Field>
      <Field label={detailsLabel} hint={t("payeeHint")} htmlFor={`${props.idPrefix}-details`}>
        {isEmailMethod ? (
          <Input
            id={`${props.idPrefix}-details`}
            type="email"
            aria-label={detailsLabel}
            required
            maxLength={320}
            placeholder={detailsPlaceholder}
            value={props.details}
            onChange={(event) => props.onDetailsChange(event.target.value)}
          />
        ) : (
          <Textarea
            id={`${props.idPrefix}-details`}
            aria-label={detailsLabel}
            required
            minLength={3}
            maxLength={1000}
            rows={3}
            placeholder={detailsPlaceholder}
            value={props.details}
            onChange={(event) => props.onDetailsChange(event.target.value)}
          />
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("legalName")} hint={t("legalNameHint")} htmlFor={`${props.idPrefix}-legal`}>
          <Input
            id={`${props.idPrefix}-legal`}
            maxLength={200}
            value={props.legalName}
            onChange={(event) => props.onLegalNameChange(event.target.value)}
          />
        </Field>
        <Field label={t("taxId")} hint={t("taxIdHint")} htmlFor={`${props.idPrefix}-tax`}>
          <Input
            id={`${props.idPrefix}-tax`}
            maxLength={64}
            value={props.taxId}
            onChange={(event) => props.onTaxIdChange(event.target.value)}
          />
        </Field>
      </div>
    </>
  );
}

type Payee = Awaited<ReturnType<typeof getPortal>>["payee"];

/** Payout method, shared by all the account's programs on this instance (on the account page). */
export function PayeeCard({
  payee,
  owed,
  className,
}: {
  payee: Payee;
  /** Money is pending or payable: a missing method is then urgent. */
  owed: boolean;
  className?: string;
}) {
  const t = useTranslations("portal");
  const tc = useTranslations("common");
  const { run, pending } = useAction();
  const [method, setMethod] = useState<PayeeMethodOption>(payee?.method ?? "paypal");
  const [details, setDetails] = useState(payee?.details ?? "");
  const [legalName, setLegalName] = useState(payee?.legalName ?? "");
  const [taxId, setTaxId] = useState(payee?.taxId ?? "");
  return (
    <Card title={t("payee")} className={className ?? "mt-4"}>
      {!payee ? (
        // Urgent only once there is money to pay out; before that it is just a reminder.
        owed ? (
          <p className="mb-3 text-sm text-destructive">{t("payeeMissing")}</p>
        ) : (
          <p className="mb-3 text-sm text-muted-foreground">{t("payeeLater")}</p>
        )
      ) : null}
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void run(
            () =>
              savePayeeFn({
                data: {
                  method,
                  details,
                  legalName: legalName.trim() || null,
                  taxId: taxId.trim() || null,
                },
              }),
            tc("saved"),
          );
        }}
      >
        <PayeeMethodFields
          method={method}
          onMethodChange={setMethod}
          details={details}
          onDetailsChange={setDetails}
          legalName={legalName}
          onLegalNameChange={setLegalName}
          taxId={taxId}
          onTaxIdChange={setTaxId}
          idPrefix="payee"
        />
        <div className="flex justify-end">
          <Button type="submit" disabled={pending}>
            {tc("save")}
          </Button>
        </div>
      </form>
    </Card>
  );
}
