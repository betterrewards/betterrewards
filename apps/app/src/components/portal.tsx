import { PAYEE_METHODS, type PayeeMethod } from "@betterrewards/core";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Card, Field, nativeSelectClass, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import {
  BANK_CURRENCIES,
  type BankCurrency,
  type StructuredAlipayDetails,
  type StructuredBankDetails,
  type StructuredPayee,
} from "~/lib/payee-structured";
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

export type PayeeMethodOption = PayeeMethod;

type BankDraft = {
  currency: BankCurrency;
  accountHolderName: string;
  routingNumber: string;
  accountNumber: string;
  accountType: "CHECKING" | "SAVINGS";
  country: string;
  state: string;
  city: string;
  firstLine: string;
  postCode: string;
  iban: string;
  sortCode: string;
  bsbCode: string;
  institutionNumber: string;
  transitNumber: string;
  bic: string;
  targetCurrency: string;
};

type AlipayDraft = {
  legalNamePinyin: string;
  alipayId: string;
  city: string;
  firstLine: string;
  postCode: string;
  dateOfBirth: string;
};

function bankDraftFrom(structured: StructuredPayee | null, fallbackName: string): BankDraft {
  const base: BankDraft = {
    currency: "USD",
    accountHolderName: fallbackName,
    routingNumber: "",
    accountNumber: "",
    accountType: "CHECKING",
    country: "US",
    state: "",
    city: "",
    firstLine: "",
    postCode: "",
    iban: "",
    sortCode: "",
    bsbCode: "",
    institutionNumber: "",
    transitNumber: "",
    bic: "",
    targetCurrency: "",
  };
  if (!structured || structured.kind !== "bank_transfer") return base;
  base.currency = structured.currency;
  base.accountHolderName = structured.accountHolderName;
  switch (structured.currency) {
    case "USD":
      return {
        ...base,
        routingNumber: structured.routingNumber,
        accountNumber: structured.accountNumber,
        accountType: structured.accountType,
        country: structured.country,
        state: structured.state,
        city: structured.city,
        firstLine: structured.firstLine,
        postCode: structured.postCode,
      };
    case "EUR":
      return { ...base, iban: structured.iban };
    case "GBP":
      return { ...base, sortCode: structured.sortCode, accountNumber: structured.accountNumber };
    case "AUD":
      return { ...base, bsbCode: structured.bsbCode, accountNumber: structured.accountNumber };
    case "CAD":
      return {
        ...base,
        institutionNumber: structured.institutionNumber,
        transitNumber: structured.transitNumber,
        accountNumber: structured.accountNumber,
        accountType: structured.accountType,
      };
    case "CNY":
      return {
        ...base,
        bic: structured.bic,
        accountNumber: structured.accountNumber,
        city: structured.city,
        firstLine: structured.firstLine,
        postCode: structured.postCode,
      };
    case "OTHER":
      return {
        ...base,
        bic: structured.bic,
        accountNumber: structured.accountNumber,
        targetCurrency: structured.targetCurrency ?? "",
        country: structured.country ?? "",
      };
    default:
      return base;
  }
}

function alipayDraftFrom(structured: StructuredPayee | null, fallbackName: string): AlipayDraft {
  if (structured && structured.kind === "alipay") {
    return {
      legalNamePinyin: structured.legalNamePinyin,
      alipayId: structured.alipayId,
      city: structured.city ?? "",
      firstLine: structured.firstLine ?? "",
      postCode: structured.postCode ?? "",
      dateOfBirth: structured.dateOfBirth ?? "",
    };
  }
  return {
    legalNamePinyin: fallbackName,
    alipayId: "",
    city: "",
    firstLine: "",
    postCode: "",
    dateOfBirth: "",
  };
}

function buildBankStructured(draft: BankDraft): StructuredBankDetails {
  switch (draft.currency) {
    case "USD":
      return {
        kind: "bank_transfer",
        currency: "USD",
        accountHolderName: draft.accountHolderName,
        routingNumber: draft.routingNumber,
        accountNumber: draft.accountNumber,
        accountType: draft.accountType,
        country: draft.country || "US",
        state: draft.state,
        city: draft.city,
        firstLine: draft.firstLine,
        postCode: draft.postCode,
      };
    case "EUR":
      return {
        kind: "bank_transfer",
        currency: "EUR",
        accountHolderName: draft.accountHolderName,
        iban: draft.iban,
      };
    case "GBP":
      return {
        kind: "bank_transfer",
        currency: "GBP",
        accountHolderName: draft.accountHolderName,
        sortCode: draft.sortCode,
        accountNumber: draft.accountNumber,
      };
    case "AUD":
      return {
        kind: "bank_transfer",
        currency: "AUD",
        accountHolderName: draft.accountHolderName,
        bsbCode: draft.bsbCode,
        accountNumber: draft.accountNumber,
      };
    case "CAD":
      return {
        kind: "bank_transfer",
        currency: "CAD",
        accountHolderName: draft.accountHolderName,
        institutionNumber: draft.institutionNumber,
        transitNumber: draft.transitNumber,
        accountNumber: draft.accountNumber,
        accountType: draft.accountType,
      };
    case "CNY":
      return {
        kind: "bank_transfer",
        currency: "CNY",
        accountHolderName: draft.accountHolderName,
        bic: draft.bic,
        accountNumber: draft.accountNumber,
        city: draft.city,
        firstLine: draft.firstLine,
        postCode: draft.postCode,
      };
    case "OTHER":
    default:
      return {
        kind: "bank_transfer",
        currency: "OTHER",
        accountHolderName: draft.accountHolderName,
        bic: draft.bic,
        accountNumber: draft.accountNumber,
        ...(draft.targetCurrency.trim() ? { targetCurrency: draft.targetCurrency.trim() } : {}),
        ...(draft.country.trim() ? { country: draft.country.trim() } : {}),
      };
  }
}

function buildAlipayStructured(draft: AlipayDraft): StructuredAlipayDetails {
  return {
    kind: "alipay",
    legalNamePinyin: draft.legalNamePinyin,
    alipayId: draft.alipayId,
    city: draft.city,
    firstLine: draft.firstLine,
    postCode: draft.postCode,
    ...(draft.dateOfBirth.trim() ? { dateOfBirth: draft.dateOfBirth.trim() } : {}),
  };
}

/**
 * Shared payout method & structured details fields.
 * Filters selectable methods strictly by the product owner's configured payout channels.
 */
export function PayeeMethodFields(props: {
  availableMethods?: readonly PayeeMethodOption[];
  method: PayeeMethodOption;
  onMethodChange: (next: PayeeMethodOption) => void;
  details: string;
  onDetailsChange: (next: string) => void;
  structured?: StructuredPayee | null;
  onStructuredChange?: (next: StructuredPayee | null) => void;
  legalName: string;
  onLegalNameChange: (next: string) => void;
  taxId: string;
  onTaxIdChange: (next: string) => void;
  idPrefix: string;
}) {
  const t = useTranslations("portal");
  const methods =
    props.availableMethods && props.availableMethods.length > 0
      ? props.availableMethods
      : PAYEE_METHODS;

  const [bank, setBank] = useState<BankDraft>(() =>
    bankDraftFrom(props.structured ?? null, props.legalName),
  );
  const [alipay, setAlipay] = useState<AlipayDraft>(() =>
    alipayDraftFrom(props.structured ?? null, props.legalName),
  );

  const updateBank = (patch: Partial<BankDraft>) => {
    const next = { ...bank, ...patch };
    setBank(next);
    props.onStructuredChange?.(buildBankStructured(next));
  };

  const updateAlipay = (patch: Partial<AlipayDraft>) => {
    const next = { ...alipay, ...patch };
    setAlipay(next);
    props.onStructuredChange?.(buildAlipayStructured(next));
  };

  const handleMethodChange = (nextMethod: PayeeMethodOption) => {
    props.onMethodChange(nextMethod);
    if (nextMethod === "bank_transfer") {
      props.onStructuredChange?.(buildBankStructured(bank));
    } else if (nextMethod === "alipay") {
      props.onStructuredChange?.(buildAlipayStructured(alipay));
    } else {
      props.onStructuredChange?.(null);
    }
  };

  const isEmailMethod = props.method === "paypal" || props.method === "wise";

  return (
    <>
      <Field label={t("payeeMethod")} htmlFor={`${props.idPrefix}-method`}>
        <select
          id={`${props.idPrefix}-method`}
          aria-label={t("payeeMethod")}
          className={nativeSelectClass}
          value={props.method}
          onChange={(event) => {
            const chosen =
              methods.find((value) => value === event.target.value) ?? methods[0] ?? "paypal";
            handleMethodChange(chosen);
          }}
        >
          {methods.map((value) => (
            <option key={value} value={value}>
              {t(`methods.${value}`)}
            </option>
          ))}
        </select>
      </Field>

      {isEmailMethod ? (
        <Field
          label={t("payeeEmailLabel", { method: t(`methods.${props.method}`) })}
          hint={t("payeeHint")}
          htmlFor={`${props.idPrefix}-details`}
        >
          <Input
            id={`${props.idPrefix}-details`}
            type={props.method === "wise" ? "email" : "text"}
            aria-label={t("payeeEmailLabel", { method: t(`methods.${props.method}`) })}
            required
            maxLength={320}
            placeholder={
              props.method === "paypal" ? t("payeePaypalPlaceholder") : t("payeeEmailPlaceholder")
            }
            value={props.details}
            onChange={(event) => props.onDetailsChange(event.target.value)}
          />
        </Field>
      ) : null}

      {props.method === "bank_transfer" ? (
        <div className="grid gap-3 rounded-lg border bg-muted/20 p-3">
          <p className="text-xs text-muted-foreground">{t("bankFormHint")}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("bankCurrency")} htmlFor={`${props.idPrefix}-bank-currency`}>
              <select
                id={`${props.idPrefix}-bank-currency`}
                className={nativeSelectClass}
                value={bank.currency}
                onChange={(e) =>
                  updateBank({
                    currency: BANK_CURRENCIES.find((c) => c === e.target.value) ?? "USD",
                  })
                }
              >
                {BANK_CURRENCIES.map((cur) => (
                  <option key={cur} value={cur}>
                    {t(`bankCurrencies.${cur}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label={bank.currency === "CNY" ? t("legalNamePinyin") : t("accountHolderName")}
              htmlFor={`${props.idPrefix}-bank-holder`}
            >
              <Input
                id={`${props.idPrefix}-bank-holder`}
                required
                maxLength={140}
                placeholder={bank.currency === "CNY" ? "San Zhang" : "Jane Doe"}
                value={bank.accountHolderName}
                onChange={(e) => updateBank({ accountHolderName: e.target.value })}
              />
            </Field>
          </div>

          {bank.currency === "USD" ? (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label={t("routingNumber")} htmlFor={`${props.idPrefix}-usd-routing`}>
                  <Input
                    id={`${props.idPrefix}-usd-routing`}
                    required
                    placeholder="021000021"
                    value={bank.routingNumber}
                    onChange={(e) => updateBank({ routingNumber: e.target.value })}
                  />
                </Field>
                <Field label={t("accountNumber")} htmlFor={`${props.idPrefix}-usd-account`}>
                  <Input
                    id={`${props.idPrefix}-usd-account`}
                    required
                    value={bank.accountNumber}
                    onChange={(e) => updateBank({ accountNumber: e.target.value })}
                  />
                </Field>
                <Field label={t("accountType")} htmlFor={`${props.idPrefix}-usd-type`}>
                  <select
                    id={`${props.idPrefix}-usd-type`}
                    className={nativeSelectClass}
                    value={bank.accountType}
                    onChange={(e) =>
                      updateBank({
                        accountType: e.target.value === "SAVINGS" ? "SAVINGS" : "CHECKING",
                      })
                    }
                  >
                    <option value="CHECKING">{t("checking")}</option>
                    <option value="SAVINGS">{t("savings")}</option>
                  </select>
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-4">
                <Field label={t("streetAddress")} htmlFor={`${props.idPrefix}-usd-street`}>
                  <Input
                    id={`${props.idPrefix}-usd-street`}
                    required
                    value={bank.firstLine}
                    onChange={(e) => updateBank({ firstLine: e.target.value })}
                  />
                </Field>
                <Field label={t("city")} htmlFor={`${props.idPrefix}-usd-city`}>
                  <Input
                    id={`${props.idPrefix}-usd-city`}
                    required
                    value={bank.city}
                    onChange={(e) => updateBank({ city: e.target.value })}
                  />
                </Field>
                <Field label={t("stateCode")} htmlFor={`${props.idPrefix}-usd-state`}>
                  <Input
                    id={`${props.idPrefix}-usd-state`}
                    required
                    maxLength={2}
                    placeholder="NY"
                    value={bank.state}
                    onChange={(e) => updateBank({ state: e.target.value })}
                  />
                </Field>
                <Field label={t("postCode")} htmlFor={`${props.idPrefix}-usd-zip`}>
                  <Input
                    id={`${props.idPrefix}-usd-zip`}
                    required
                    value={bank.postCode}
                    onChange={(e) => updateBank({ postCode: e.target.value })}
                  />
                </Field>
              </div>
            </>
          ) : null}

          {bank.currency === "EUR" ? (
            <Field label="IBAN" htmlFor={`${props.idPrefix}-eur-iban`}>
              <Input
                id={`${props.idPrefix}-eur-iban`}
                required
                placeholder="DE89 3704 0044 0532 0130 00"
                value={bank.iban}
                onChange={(e) => updateBank({ iban: e.target.value })}
              />
            </Field>
          ) : null}

          {bank.currency === "GBP" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("sortCode")} htmlFor={`${props.idPrefix}-gbp-sort`}>
                <Input
                  id={`${props.idPrefix}-gbp-sort`}
                  required
                  placeholder="20-00-00"
                  value={bank.sortCode}
                  onChange={(e) => updateBank({ sortCode: e.target.value })}
                />
              </Field>
              <Field label={t("accountNumber")} htmlFor={`${props.idPrefix}-gbp-account`}>
                <Input
                  id={`${props.idPrefix}-gbp-account`}
                  required
                  placeholder="12345678"
                  value={bank.accountNumber}
                  onChange={(e) => updateBank({ accountNumber: e.target.value })}
                />
              </Field>
            </div>
          ) : null}

          {bank.currency === "AUD" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="BSB" htmlFor={`${props.idPrefix}-aud-bsb`}>
                <Input
                  id={`${props.idPrefix}-aud-bsb`}
                  required
                  placeholder="062-000"
                  value={bank.bsbCode}
                  onChange={(e) => updateBank({ bsbCode: e.target.value })}
                />
              </Field>
              <Field label={t("accountNumber")} htmlFor={`${props.idPrefix}-aud-account`}>
                <Input
                  id={`${props.idPrefix}-aud-account`}
                  required
                  value={bank.accountNumber}
                  onChange={(e) => updateBank({ accountNumber: e.target.value })}
                />
              </Field>
            </div>
          ) : null}

          {bank.currency === "CAD" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("institutionNumber")} htmlFor={`${props.idPrefix}-cad-inst`}>
                <Input
                  id={`${props.idPrefix}-cad-inst`}
                  required
                  placeholder="003"
                  value={bank.institutionNumber}
                  onChange={(e) => updateBank({ institutionNumber: e.target.value })}
                />
              </Field>
              <Field label={t("transitNumber")} htmlFor={`${props.idPrefix}-cad-transit`}>
                <Input
                  id={`${props.idPrefix}-cad-transit`}
                  required
                  placeholder="12345"
                  value={bank.transitNumber}
                  onChange={(e) => updateBank({ transitNumber: e.target.value })}
                />
              </Field>
              <Field label={t("accountNumber")} htmlFor={`${props.idPrefix}-cad-account`}>
                <Input
                  id={`${props.idPrefix}-cad-account`}
                  required
                  value={bank.accountNumber}
                  onChange={(e) => updateBank({ accountNumber: e.target.value })}
                />
              </Field>
              <Field label={t("accountType")} htmlFor={`${props.idPrefix}-cad-type`}>
                <select
                  id={`${props.idPrefix}-cad-type`}
                  className={nativeSelectClass}
                  value={bank.accountType}
                  onChange={(e) =>
                    updateBank({
                      accountType: e.target.value === "SAVINGS" ? "SAVINGS" : "CHECKING",
                    })
                  }
                >
                  <option value="CHECKING">{t("checking")}</option>
                  <option value="SAVINGS">{t("savings")}</option>
                </select>
              </Field>
            </div>
          ) : null}

          {bank.currency === "CNY" ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="SWIFT / BIC" htmlFor={`${props.idPrefix}-cny-bic`}>
                  <Input
                    id={`${props.idPrefix}-cny-bic`}
                    required
                    placeholder="ICBKCNBJ"
                    value={bank.bic}
                    onChange={(e) => updateBank({ bic: e.target.value })}
                  />
                </Field>
                <Field label={t("accountNumber")} htmlFor={`${props.idPrefix}-cny-acct`}>
                  <Input
                    id={`${props.idPrefix}-cny-acct`}
                    required
                    value={bank.accountNumber}
                    onChange={(e) => updateBank({ accountNumber: e.target.value })}
                  />
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label={t("streetAddress")} htmlFor={`${props.idPrefix}-cny-street`}>
                  <Input
                    id={`${props.idPrefix}-cny-street`}
                    required
                    placeholder="100 Nanjing Road"
                    value={bank.firstLine}
                    onChange={(e) => updateBank({ firstLine: e.target.value })}
                  />
                </Field>
                <Field label={t("city")} htmlFor={`${props.idPrefix}-cny-city`}>
                  <Input
                    id={`${props.idPrefix}-cny-city`}
                    required
                    placeholder="Shanghai"
                    value={bank.city}
                    onChange={(e) => updateBank({ city: e.target.value })}
                  />
                </Field>
                <Field label={t("postCode")} htmlFor={`${props.idPrefix}-cny-zip`}>
                  <Input
                    id={`${props.idPrefix}-cny-zip`}
                    required
                    placeholder="200001"
                    value={bank.postCode}
                    onChange={(e) => updateBank({ postCode: e.target.value })}
                  />
                </Field>
              </div>
            </>
          ) : null}

          {bank.currency === "OTHER" ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="SWIFT / BIC" htmlFor={`${props.idPrefix}-swift-bic`}>
                <Input
                  id={`${props.idPrefix}-swift-bic`}
                  required
                  placeholder="DEUTDEFF"
                  value={bank.bic}
                  onChange={(e) => updateBank({ bic: e.target.value })}
                />
              </Field>
              <Field label={t("accountNumber")} htmlFor={`${props.idPrefix}-swift-acct`}>
                <Input
                  id={`${props.idPrefix}-swift-acct`}
                  required
                  value={bank.accountNumber}
                  onChange={(e) => updateBank({ accountNumber: e.target.value })}
                />
              </Field>
              <Field label={t("targetCurrencyCode")} htmlFor={`${props.idPrefix}-swift-cur`}>
                <Input
                  id={`${props.idPrefix}-swift-cur`}
                  maxLength={3}
                  placeholder="SGD"
                  value={bank.targetCurrency}
                  onChange={(e) => updateBank({ targetCurrency: e.target.value })}
                />
              </Field>
            </div>
          ) : null}
        </div>
      ) : null}

      {props.method === "alipay" ? (
        <div className="grid gap-3 rounded-lg border bg-muted/20 p-3">
          <p className="text-xs text-muted-foreground">{t("alipayFormHint")}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label={t("legalNamePinyin")}
              hint={t("alipayPinyinHint")}
              htmlFor={`${props.idPrefix}-alipay-name`}
            >
              <Input
                id={`${props.idPrefix}-alipay-name`}
                required
                placeholder="San Zhang"
                value={alipay.legalNamePinyin}
                onChange={(e) => updateAlipay({ legalNamePinyin: e.target.value })}
              />
            </Field>
            <Field
              label={t("alipayId")}
              hint={t("alipayIdHint")}
              htmlFor={`${props.idPrefix}-alipay-id`}
            >
              <Input
                id={`${props.idPrefix}-alipay-id`}
                required
                placeholder="13800138000 / you@example.com"
                value={alipay.alipayId}
                onChange={(e) => updateAlipay({ alipayId: e.target.value })}
              />
            </Field>
          </div>
          <p className="m-0 text-xs text-muted-foreground">{t("alipayAddressHint")}</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t("streetAddress")} htmlFor={`${props.idPrefix}-alipay-street`}>
              <Input
                id={`${props.idPrefix}-alipay-street`}
                placeholder="100 Nanjing Road"
                value={alipay.firstLine}
                onChange={(e) => updateAlipay({ firstLine: e.target.value })}
              />
            </Field>
            <Field label={t("city")} htmlFor={`${props.idPrefix}-alipay-city`}>
              <Input
                id={`${props.idPrefix}-alipay-city`}
                placeholder="Shanghai"
                value={alipay.city}
                onChange={(e) => updateAlipay({ city: e.target.value })}
              />
            </Field>
            <Field label={t("postCode")} htmlFor={`${props.idPrefix}-alipay-zip`}>
              <Input
                id={`${props.idPrefix}-alipay-zip`}
                placeholder="200001"
                value={alipay.postCode}
                onChange={(e) => updateAlipay({ postCode: e.target.value })}
              />
            </Field>
          </div>
          <Field label={t("dateOfBirthOptional")} htmlFor={`${props.idPrefix}-alipay-dob`}>
            <Input
              id={`${props.idPrefix}-alipay-dob`}
              type="date"
              value={alipay.dateOfBirth}
              onChange={(e) => updateAlipay({ dateOfBirth: e.target.value })}
            />
          </Field>
        </div>
      ) : null}

      {props.method === "other" ? (
        <Field
          label={t("payeeDetails")}
          hint={t("payeeHint")}
          htmlFor={`${props.idPrefix}-details`}
        >
          <Textarea
            id={`${props.idPrefix}-details`}
            aria-label={t("payeeDetails")}
            required
            minLength={3}
            maxLength={1000}
            rows={3}
            placeholder={t("payeeOtherPlaceholder")}
            value={props.details}
            onChange={(event) => props.onDetailsChange(event.target.value)}
          />
        </Field>
      ) : null}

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
  availableMethods,
  owed,
  className,
}: {
  payee: Payee;
  availableMethods?: readonly PayeeMethodOption[];
  /** Money is pending or payable: a missing method is then urgent. */
  owed: boolean;
  className?: string;
}) {
  const t = useTranslations("portal");
  const tc = useTranslations("common");
  const { run, pending } = useAction();
  const allowed =
    availableMethods && availableMethods.length > 0 ? availableMethods : PAYEE_METHODS;
  const savedUnsupported = Boolean(payee && !allowed.includes(payee.method));
  const initialMethod: PayeeMethodOption =
    payee && allowed.includes(payee.method) ? payee.method : (allowed[0] ?? "paypal");

  const [method, setMethod] = useState<PayeeMethodOption>(initialMethod);
  const [details, setDetails] = useState(payee?.details ?? "");
  const [structured, setStructured] = useState<StructuredPayee | null>(() => {
    if (payee?.structured) return payee.structured;
    if (initialMethod === "bank_transfer") {
      return buildBankStructured(bankDraftFrom(null, payee?.legalName ?? ""));
    }
    if (initialMethod === "alipay") {
      return buildAlipayStructured(alipayDraftFrom(null, payee?.legalName ?? ""));
    }
    return null;
  });
  const [legalName, setLegalName] = useState(payee?.legalName ?? "");
  const [taxId, setTaxId] = useState(payee?.taxId ?? "");

  return (
    <Card title={t("payee")} className={className ?? "mt-4"}>
      {savedUnsupported && payee ? (
        <p className="mb-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          {t("payeeMethodUnsupported", {
            current: t(`methods.${payee.method}`),
          })}
        </p>
      ) : !payee ? (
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
                  structured: method === "bank_transfer" || method === "alipay" ? structured : null,
                  legalName: legalName.trim() || null,
                  taxId: taxId.trim() || null,
                },
              }),
            tc("saved"),
          );
        }}
      >
        <PayeeMethodFields
          availableMethods={allowed}
          method={method}
          onMethodChange={setMethod}
          details={details}
          onDetailsChange={setDetails}
          structured={structured}
          onStructuredChange={setStructured}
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
