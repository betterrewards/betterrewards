import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import {
  Card,
  CopyField,
  Empty,
  Field,
  Money,
  nativeSelectClass,
  PageHeader,
  PromptButton,
  StatusBadge,
  useAction,
} from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { EntriesTable } from "~/components/entries-table";
import { formatDate, useDisplayTimeZone } from "~/lib/format";
import {
  addReferralCodeFn,
  createPromotionCodeFn,
  getPartner,
  mapPromotionCodeFn,
  setPartnerOverrideFn,
  setPartnerStatusFn,
} from "~/server/fns/admin";

export const Route = createFileRoute("/admin/partners/$id")({
  loader: ({ params }) => getPartner({ data: { id: params.id } }),
  component: PartnerPage,
});

function PartnerPage() {
  const t = useTranslations("partners");
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const data = Route.useLoaderData();
  const { partner, program } = data;
  const { run, pending } = useAction();
  const [newCode, setNewCode] = useState("");
  const [promoId, setPromoId] = useState("");

  const links = data.codes
    .filter((code) => !code.disabledAt)
    .flatMap((code) => {
      const via = new URL(program.destinationUrl);
      via.searchParams.set("via", code.code);
      return [
        via.toString(),
        ...(data.trackingDomain ? [`https://${data.trackingDomain}/${code.code}`] : []),
      ];
    });

  return (
    <>
      <PageHeader
        title={partner.name}
        description={`${partner.email}${partner.externalId ? ` · ${t("externalId")}: ${partner.externalId}` : ""} · ${program.name}`}
        actions={
          <>
            <StatusBadge state={partner.status} />
            {partner.leftAt ? (
              <span className="text-xs text-muted-foreground">{t("leftProgram")}</span>
            ) : partner.status !== "approved" ? (
              <>
                <Button
                  size="sm"
                  disabled={pending}
                  onClick={() =>
                    void run(() =>
                      setPartnerStatusFn({ data: { id: partner.id, status: "approved" } }),
                    )
                  }
                >
                  {partner.status === "suspended" ? t("reinstate") : t("approve")}
                </Button>
                {partner.status === "pending" ? (
                  <PromptButton
                    label={t("reject")}
                    title={t("rejectTitle", { name: partner.name })}
                    description={t("rejectHint")}
                    fieldLabel={t("rejectReason")}
                    variant="ghost"
                    disabled={pending}
                    onConfirm={(reason) =>
                      void run(() =>
                        setPartnerStatusFn({
                          data: { id: partner.id, status: "rejected", reason: reason || null },
                        }),
                      )
                    }
                  />
                ) : null}
              </>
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
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t("links")}>
          {links.length === 0 ? (
            <Empty>{tc("none")}</Empty>
          ) : (
            <div className="grid gap-2">
              {links.map((link) => (
                <CopyField key={link} value={link} />
              ))}
            </div>
          )}
          {partner.applicationNote ? (
            <p className="mt-4 text-sm text-muted-foreground">
              {t("applicationNote")}: {partner.applicationNote}
            </p>
          ) : null}
          {partner.statusReason ? (
            <p className="mt-2 text-sm text-muted-foreground">
              {t("rejectReason")}: {partner.statusReason}
            </p>
          ) : null}
          <p className="mt-2 text-sm text-muted-foreground">
            {t("termsAccepted")}:{" "}
            {partner.termsAcceptedAt
              ? formatDate(partner.termsAcceptedAt, locale, timeZone)
              : tc("none")}
          </p>
          <div className="mt-4 grid gap-1 text-sm">
            <span className="font-medium">{t("payee")}</span>
            {data.payee ? (
              <span className="whitespace-pre-wrap text-muted-foreground">
                {t(`payeeMethods.${data.payee.method}`)}:{" "}
                {data.payee.details ?? t("payeeUnreadable")}
                {data.payee.legalName ? `\n${t("legalName")}: ${data.payee.legalName}` : ""}
                {data.payee.taxId ? `\n${t("taxId")}: ${data.payee.taxId}` : ""}
              </span>
            ) : (
              <span className="text-muted-foreground">{t("payeeMissing")}</span>
            )}
          </div>
          {data.otherPrograms.length > 0 ? (
            <div className="mt-4 grid gap-1 text-sm">
              <span className="font-medium">{t("otherPrograms")}</span>
              {data.otherPrograms.map((other) => (
                <Link
                  key={other.partnerId}
                  to="/admin/partners/$id"
                  params={{ id: other.partnerId }}
                  className="underline"
                >
                  {other.programName} ({other.status})
                </Link>
              ))}
            </div>
          ) : null}
        </Card>

        <Card title={tc("amount")}>
          {data.balances.length === 0 ? (
            <Empty>{tc("none")}</Empty>
          ) : (
            <ul className="grid gap-2 text-sm">
              {data.balances.map((balance) => (
                <li key={balance.currency} className="grid grid-cols-3 gap-2">
                  <span>
                    <StatusBadge state="pending" />{" "}
                    <Money amount={balance.pending} currency={balance.currency} />
                  </span>
                  <span>
                    <StatusBadge state="approved" />{" "}
                    <Money amount={balance.approved} currency={balance.currency} />
                  </span>
                  <span>
                    <StatusBadge state="paid" />{" "}
                    <Money amount={balance.paid} currency={balance.currency} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={t("codes")}>
          {data.codes.length === 0 && partner.requestedCode ? (
            <p className="mb-3 text-sm">
              {t("requestedCode")}: <code className="font-mono">{partner.requestedCode}</code>
            </p>
          ) : null}
          <ul className="mb-3 grid gap-1 font-mono text-sm">
            {data.codes.map((code) => (
              <li
                key={code.id}
                className={code.disabledAt ? "text-muted-foreground line-through" : ""}
              >
                {code.code}
              </li>
            ))}
          </ul>
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void run(() => addReferralCodeFn({ data: { id: partner.id, code: newCode } })).then(
                (code) => {
                  if (code) setNewCode("");
                },
              );
            }}
          >
            <Input
              value={newCode}
              onChange={(e) => setNewCode(e.target.value)}
              placeholder="spring-launch"
              aria-label={t("addCode")}
            />
            <Button type="submit" variant="outline" disabled={pending || newCode.length < 2}>
              {t("addCode")}
            </Button>
          </form>
        </Card>

        <Card title={t("promotionCodes")}>
          {data.promotionCodes.length === 0 ? (
            <Empty>{tc("none")}</Empty>
          ) : (
            <ul className="mb-3 grid gap-1 text-sm">
              {data.promotionCodes.map((promo) => (
                <li key={promo.id} className="flex items-center justify-between gap-2">
                  <span className="font-mono">{promo.code}</span>
                  <StatusBadge state={promo.active ? "active" : "archived"} />
                </li>
              ))}
            </ul>
          )}
          <div className="grid gap-2">
            {program.stripeCouponId ? (
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => void run(() => createPromotionCodeFn({ data: { id: partner.id } }))}
              >
                {t("createPromotionCode")}
              </Button>
            ) : null}
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void run(() =>
                  mapPromotionCodeFn({
                    data: { id: partner.id, stripePromotionCodeId: promoId.trim() },
                  }),
                ).then(() => setPromoId(""));
              }}
            >
              <Input
                value={promoId}
                onChange={(e) => setPromoId(e.target.value)}
                placeholder="promo_…"
                aria-label={t("promotionCodeId")}
              />
              <Button
                type="submit"
                variant="outline"
                disabled={pending || !promoId.startsWith("promo_")}
              >
                {t("mapPromotionCode")}
              </Button>
            </form>
          </div>
        </Card>

        <OverrideCard partnerId={partner.id} override={data.override} />
      </div>

      <Card title={t("ledger")} className="mt-4">
        <EntriesTable entries={data.entries} showPartner={false} />
      </Card>
      <p className="mt-2 text-xs text-muted-foreground">
        {formatDate(partner.createdAt, locale, timeZone)}
      </p>
    </>
  );
}

type Override = Awaited<ReturnType<typeof getPartner>>["override"];

const RATE_TYPES = ["", "percent", "flat"] as const;
const DURATION_KINDS = ["", "first_payment", "fixed_months", "lifetime"] as const;
const pick = <T extends string>(options: readonly [T, ...T[]], value: string): T =>
  options.find((option) => option === value) ?? options[0];

function OverrideCard(props: { partnerId: string; override: Override }) {
  const t = useTranslations("partners");
  const tp = useTranslations("programs");
  const tc = useTranslations("common");
  const { run, pending } = useAction();
  const rate = props.override?.rate;
  const duration = props.override?.duration;
  const [rateType, setRateType] = useState<"" | "percent" | "flat">(rate?.type ?? "");
  const [percent, setPercent] = useState(rate?.type === "percent" ? String(rate.bps / 100) : "");
  const [flatAmount, setFlatAmount] = useState(rate?.type === "flat" ? String(rate.amount) : "");
  const [flatCurrency, setFlatCurrency] = useState(rate?.type === "flat" ? rate.currency : "usd");
  const [durationKind, setDurationKind] = useState<
    "" | "first_payment" | "fixed_months" | "lifetime"
  >(duration?.kind ?? "");
  const [months, setMonths] = useState(
    duration?.kind === "fixed_months" ? String(duration.months) : "12",
  );
  const [holdDays, setHoldDays] = useState(
    props.override?.holdDays === undefined ? "" : String(props.override.holdDays),
  );

  function submit(clear: boolean) {
    const data = clear
      ? { id: props.partnerId, rate: null, duration: null, holdDays: null }
      : {
          id: props.partnerId,
          rate:
            rateType === "percent"
              ? { type: "percent" as const, bps: Math.round(Number(percent) * 100) }
              : rateType === "flat"
                ? { type: "flat" as const, amount: Number(flatAmount), currency: flatCurrency }
                : null,
          duration:
            durationKind === "fixed_months"
              ? { kind: "fixed_months" as const, months: Number(months) }
              : durationKind === ""
                ? null
                : { kind: durationKind },
          holdDays: holdDays === "" ? null : Number(holdDays),
        };
    void run(() => setPartnerOverrideFn({ data }), tc("save"));
  }

  return (
    <Card title={t("override")}>
      <p className="mb-3 text-xs text-muted-foreground">{t("overrideHint")}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={tp("rate")}>
          <select
            className={nativeSelectClass}
            value={rateType}
            onChange={(e) => setRateType(pick(RATE_TYPES, e.target.value))}
          >
            <option value="">—</option>
            <option value="percent">{tp("percent")}</option>
            <option value="flat">{tp("flat")}</option>
          </select>
        </Field>
        {rateType === "percent" ? (
          <Field label={tp("percentValue")}>
            <Input
              type="number"
              min={0}
              max={100}
              step="0.01"
              value={percent}
              onChange={(e) => setPercent(e.target.value)}
            />
          </Field>
        ) : rateType === "flat" ? (
          <div className="grid grid-cols-2 gap-2">
            <Field label={tp("flatAmount")}>
              <Input
                type="number"
                min={1}
                value={flatAmount}
                onChange={(e) => setFlatAmount(e.target.value)}
              />
            </Field>
            <Field label={tc("currency")}>
              <Input
                value={flatCurrency}
                maxLength={3}
                onChange={(e) => setFlatCurrency(e.target.value.toLowerCase())}
              />
            </Field>
          </div>
        ) : (
          <span />
        )}
        <Field label={tp("duration")}>
          <select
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
        {durationKind === "fixed_months" ? (
          <Field label={tp("months")}>
            <Input
              type="number"
              min={1}
              max={120}
              value={months}
              onChange={(e) => setMonths(e.target.value)}
            />
          </Field>
        ) : (
          <span />
        )}
        <Field label={tp("holdDays")}>
          <Input
            type="number"
            min={0}
            max={365}
            value={holdDays}
            onChange={(e) => setHoldDays(e.target.value)}
          />
        </Field>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" disabled={pending} onClick={() => submit(true)}>
          {t("clearOverride")}
        </Button>
        <Button disabled={pending} onClick={() => submit(false)}>
          {tc("save")}
        </Button>
      </div>
    </Card>
  );
}
