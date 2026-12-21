import {
  currencyExponent,
  formatMinorUnits,
  parseMajorUnits,
  type CommissionDuration,
  type CommissionRate,
  type CommissionRule,
  type PartnerOverride,
} from "@betterrewards/core";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { Field, nativeSelectClass } from "~/components/kit";
import { Input } from "~/components/ui/input";

/** One terms layer as the forms edit it: a null field inherits. Null draft = invalid input. */
export type TermsDraft = {
  rate: CommissionRate | null;
  duration: CommissionDuration | null;
  holdDays: number | null;
};

const RATE_TYPES = ["", "percent", "flat"] as const;
const DURATION_KINDS = ["", "first_payment", "fixed_months", "lifetime"] as const;
const pick = <T extends string>(options: readonly [T, ...T[]], value: string): T =>
  options.find((option) => option === value) ?? options[0];

const wholeNumber = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value.trim()) : null);

const formatRate = (value: CommissionRate) =>
  value.type === "percent"
    ? `${value.bps / 100}%`
    : `${formatMinorUnits(value.amount, value.currency)} ${value.currency.toUpperCase()}`;

/**
 * The rate, duration and hold-days fields of a commission terms layer (a partner's override
 * or a group's terms), shared by both forms. Empty means "inherits": the placeholder and the
 * note under each select show the value that stands in force. Amounts are parsed in minor
 * units for the typed currency, so a flat JPY amount and 0% survive a save and reload;
 * anything unparseable makes the draft null instead of silently becoming zero.
 * Parents remount it (key by the record's updated time) when the initial terms change.
 */
export function CommissionTermsFields(props: {
  initial: PartnerOverride | null;
  inherited: CommissionRule;
  onDraft: (draft: TermsDraft | null) => void;
}) {
  const tp = useTranslations("programs");
  const tc = useTranslations("common");
  const id = useId();
  const rate = props.initial?.rate;
  const duration = props.initial?.duration;
  const [rateType, setRateType] = useState<"" | "percent" | "flat">(rate?.type ?? "");
  const [percent, setPercent] = useState(rate?.type === "percent" ? String(rate.bps / 100) : "");
  const [flatAmount, setFlatAmount] = useState(
    rate?.type === "flat" ? formatMinorUnits(rate.amount, rate.currency) : "",
  );
  const [flatCurrency, setFlatCurrency] = useState(rate?.type === "flat" ? rate.currency : "usd");
  const [durationKind, setDurationKind] = useState<
    "" | "first_payment" | "fixed_months" | "lifetime"
  >(duration?.kind ?? "");
  const [months, setMonths] = useState(
    duration?.kind === "fixed_months" ? String(duration.months) : "12",
  );
  const [holdDays, setHoldDays] = useState(
    props.initial?.holdDays === undefined || props.initial?.holdDays === null
      ? ""
      : String(props.initial.holdDays),
  );

  // Parsing, validity and the draft itself, memoised so the effect below fires only on change.
  const parsed = useMemo(() => {
    const percentValue = percent.trim();
    const percentBps =
      rateType === "percent" && /^\d+(\.\d{1,2})?$/.test(percentValue)
        ? Math.round(Number(percentValue) * 100)
        : null;
    const flatMinor = parseMajorUnits(flatAmount, flatCurrency);
    const flatValid = /^[a-z]{3}$/.test(flatCurrency) && flatMinor !== null && flatMinor > 0;
    const monthCount = wholeNumber(months);
    const monthValid = monthCount !== null && monthCount >= 1 && monthCount <= 120;
    const holdValue = wholeNumber(holdDays);
    const holdValid = holdDays.trim() === "" || (holdValue !== null && holdValue <= 365);
    const percentInvalid = rateType === "percent" && (percentBps === null || percentBps > 10_000);
    const draft: TermsDraft | null =
      percentInvalid ||
      (rateType === "flat" && !flatValid) ||
      (durationKind === "fixed_months" && !monthValid) ||
      !holdValid
        ? null
        : {
            rate:
              rateType === "percent" && percentBps !== null
                ? { type: "percent" as const, bps: percentBps }
                : rateType === "flat" && flatValid && flatMinor !== null
                  ? { type: "flat" as const, amount: flatMinor, currency: flatCurrency }
                  : null,
            duration:
              durationKind === "fixed_months" && monthCount !== null
                ? { kind: "fixed_months" as const, months: monthCount }
                : durationKind === "first_payment"
                  ? { kind: "first_payment" as const }
                  : durationKind === "lifetime"
                    ? { kind: "lifetime" as const }
                    : null,
            holdDays: holdDays.trim() === "" ? null : holdValue,
          };
    return { draft, percentInvalid, flatValid, monthValid, holdValid };
  }, [rateType, percent, flatAmount, flatCurrency, durationKind, months, holdDays]);

  const { onDraft } = props;
  useEffect(() => {
    onDraft(parsed.draft);
  }, [parsed.draft, onDraft]);
  const formatDuration = (value: CommissionDuration) =>
    value.kind === "first_payment"
      ? tp("firstPayment")
      : value.kind === "lifetime"
        ? tp("lifetime")
        : tp("monthsCount", { months: value.months });
  const inheritedFlatExample = formatMinorUnits(
    10 * 10 ** currencyExponent(flatCurrency),
    flatCurrency,
  );

  return (
    <div className="grid gap-4 md:grid-cols-3">
      <div className="grid content-start gap-3">
        <Field label={tp("rate")} htmlFor={`${id}-rate`}>
          <select
            id={`${id}-rate`}
            className={nativeSelectClass}
            value={rateType}
            onChange={(e) => setRateType(pick(RATE_TYPES, e.target.value))}
          >
            <option value="">—</option>
            <option value="percent">{tp("percent")}</option>
            <option value="flat">{tp("flat")}</option>
          </select>
        </Field>
        {rateType === "" ? (
          <p className="text-xs text-muted-foreground">
            {tp("inheritsValue", { value: formatRate(props.inherited.rate) })}
          </p>
        ) : rateType === "percent" ? (
          <Field
            label={tp("percentValue")}
            htmlFor={`${id}-percent`}
            error={parsed.percentInvalid ? tp("invalidPercent") : null}
          >
            <Input
              id={`${id}-percent`}
              type="number"
              min={0}
              max={100}
              step="0.01"
              placeholder={
                props.inherited.rate.type === "percent"
                  ? String(props.inherited.rate.bps / 100)
                  : "0"
              }
              value={percent}
              onChange={(e) => setPercent(e.target.value)}
            />
          </Field>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <Field
              label={tp("flatAmount")}
              htmlFor={`${id}-flat`}
              error={
                !parsed.flatValid
                  ? tp("invalidAmount", { currency: flatCurrency.toUpperCase() || "…" })
                  : null
              }
            >
              <Input
                id={`${id}-flat`}
                inputMode="decimal"
                placeholder={inheritedFlatExample}
                value={flatAmount}
                onChange={(e) => setFlatAmount(e.target.value)}
              />
            </Field>
            <Field label={tc("currency")} htmlFor={`${id}-currency`}>
              <Input
                id={`${id}-currency`}
                value={flatCurrency}
                maxLength={3}
                placeholder={
                  props.inherited.rate.type === "flat" ? props.inherited.rate.currency : "usd"
                }
                onChange={(e) => setFlatCurrency(e.target.value.toLowerCase())}
              />
            </Field>
          </div>
        )}
      </div>
      <div className="grid content-start gap-3">
        <Field label={tp("duration")} htmlFor={`${id}-duration`}>
          <select
            id={`${id}-duration`}
            className={nativeSelectClass}
            value={durationKind}
            onChange={(e) => setDurationKind(pick(DURATION_KINDS, e.target.value))}
          >
            <option value="">—</option>
            <option value="first_payment">{tp("firstPayment")}</option>
            <option value="fixed_months">{tp("fixedMonths")}</option>
            <option value="lifetime">{tp("lifetime")}</option>
          </select>
        </Field>
        {durationKind === "" ? (
          <p className="text-xs text-muted-foreground">
            {tp("inheritsValue", { value: formatDuration(props.inherited.duration) })}
          </p>
        ) : durationKind === "fixed_months" ? (
          <Field
            label={tp("months")}
            htmlFor={`${id}-months`}
            error={!parsed.monthValid ? tp("invalidMonths") : null}
          >
            <Input
              id={`${id}-months`}
              type="number"
              min={1}
              max={120}
              placeholder={
                props.inherited.duration.kind === "fixed_months"
                  ? String(props.inherited.duration.months)
                  : "12"
              }
              value={months}
              onChange={(e) => setMonths(e.target.value)}
            />
          </Field>
        ) : null}
      </div>
      <Field
        label={tp("holdDays")}
        htmlFor={`${id}-hold`}
        error={!parsed.holdValid ? tp("invalidHoldDays") : null}
      >
        <Input
          id={`${id}-hold`}
          type="number"
          min={0}
          max={365}
          placeholder={String(props.inherited.holdDays)}
          value={holdDays}
          onChange={(e) => setHoldDays(e.target.value)}
        />
      </Field>
    </div>
  );
}
