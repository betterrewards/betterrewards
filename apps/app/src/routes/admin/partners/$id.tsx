import { formatMinorUnits, parseMajorUnits } from "@betterrewards/core";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ExternalLink, FileText } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import {
  Card,
  ConfirmButton,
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
import { partnerShortLink } from "~/lib/links";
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
  const to = useTranslations("overview");
  const tpp = useTranslations("partnerProfile");
  const tc = useTranslations("common");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const data = Route.useLoaderData();
  const { partner, program } = data;
  const { run, pending } = useAction();
  const [newCode, setNewCode] = useState("");
  const [promoId, setPromoId] = useState("");
  const isPending = partner.status === "pending";

  const links = data.codes
    .filter((code) => !code.disabledAt)
    .flatMap((code) => {
      const via = new URL(program.destinationUrl);
      via.searchParams.set("via", code.code);
      return [
        via.toString(),
        ...[
          partnerShortLink(
            { template: data.shortLinkTemplate, trackingDomain: data.trackingDomain },
            code.code,
          ),
        ].filter((link): link is string => link !== null),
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
                  loading={pending}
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
                    confirmLabel={t("rejectTitle", { name: partner.name })}
                    fieldLabel={t("rejectReason")}
                    presets={[
                      to("declinePresets.audience"),
                      to("declinePresets.proof"),
                      to("declinePresets.policy"),
                    ]}
                    variant="danger"
                    loading={pending}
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
          </>
        }
      />

      <Card title={t("profileCard")} className="mb-4">
        {data.profile ? (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="grid gap-3 text-sm">
              {data.profile.bio ? (
                <div>
                  <div className="text-xs font-medium text-muted-foreground">{t("bio")}</div>
                  <p className="mt-1 whitespace-pre-wrap">{data.profile.bio}</p>
                </div>
              ) : null}
              <div className="flex flex-wrap gap-4">
                {data.profile.websiteUrl ? (
                  <div>
                    <div className="text-xs font-medium text-muted-foreground">{t("website")}</div>
                    <a
                      href={data.profile.websiteUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-0.5 inline-flex items-center gap-1 underline underline-offset-4"
                    >
                      {data.profile.websiteUrl}
                      <ExternalLink className="size-3.5" aria-hidden />
                    </a>
                  </div>
                ) : null}
                {data.profile.audienceSize ? (
                  <div>
                    <div className="text-xs font-medium text-muted-foreground">{t("audience")}</div>
                    <div className="mt-0.5 font-medium">
                      {tpp(`audiences.${data.profile.audienceSize}`)}
                    </div>
                  </div>
                ) : null}
              </div>
              {data.profile.channels.length > 0 ? (
                <div>
                  <div className="mb-1.5 text-xs font-medium text-muted-foreground">
                    {t("channels")}
                  </div>
                  <ul className="m-0 grid list-none gap-1.5 p-0">
                    {data.profile.channels.map((channel, index) => (
                      <li
                        key={`${channel.kind}-${index}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
                      >
                        <a
                          href={channel.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-w-0 items-center gap-1.5 font-medium hover:underline"
                        >
                          <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-xs">
                            {tpp(`channelKinds.${channel.kind}`)}
                          </span>
                          <span className="truncate">{channel.url}</span>
                          <ExternalLink className="size-3 flex-none" aria-hidden />
                        </a>
                        {channel.followers ? (
                          <span className="text-muted-foreground">{channel.followers}</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
            <div className="grid content-start gap-3 text-sm">
              <div className="text-xs font-medium text-muted-foreground">{t("proofs")}</div>
              {data.profile.proofFiles.length === 0 && data.profile.proofLinks.length === 0 ? (
                <p className="text-xs text-muted-foreground">{tc("none")}</p>
              ) : (
                <ul className="m-0 grid list-none gap-2 p-0">
                  {data.profile.proofFiles.map((file) => (
                    <li key={file.id}>
                      <a
                        href={`/api/partner-proofs/${file.id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs hover:bg-accent"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <FileText
                            className="size-4 flex-none text-muted-foreground"
                            aria-hidden
                          />
                          <span className="truncate font-medium">{file.fileName}</span>
                        </span>
                        <ExternalLink
                          className="size-3.5 flex-none text-muted-foreground"
                          aria-hidden
                        />
                      </a>
                    </li>
                  ))}
                  {data.profile.proofLinks.map((link, index) => (
                    <li key={`proof-link-${index}`}>
                      <a
                        href={link.url}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs hover:bg-accent"
                      >
                        <span className="min-w-0">
                          <span className="block font-medium">{link.label}</span>
                          <span className="block truncate text-muted-foreground">{link.url}</span>
                        </span>
                        <ExternalLink
                          className="size-3.5 flex-none text-muted-foreground"
                          aria-hidden
                        />
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("profileMissing")}</p>
        )}
      </Card>

      <Card title={t("applicationCard")} className="mb-4">
        <div className="grid gap-4 text-sm sm:grid-cols-2">
          <div className="grid content-start gap-2.5">
            {partner.source ? (
              <div>
                <div className="text-xs font-medium text-muted-foreground">{t("source")}</div>
                <p className="mt-0.5">
                  <span className="rounded border px-1.5 py-px font-mono text-xs">
                    {partner.source}
                  </span>
                  <span className="ml-2 text-xs text-muted-foreground">{t("sourceHint")}</span>
                </p>
                {(partner.sourceAttributes ?? []).length > 0 ? (
                  <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                    {(partner.sourceAttributes ?? []).map((entry, index) => (
                      <div key={`attr-${index}`} className="contents">
                        <dt className="text-muted-foreground">{entry.label}</dt>
                        <dd className="min-w-0 truncate">
                          {entry.url ? (
                            <a
                              href={entry.url}
                              target="_blank"
                              rel="noreferrer nofollow"
                              className="underline underline-offset-2"
                            >
                              {entry.value}
                            </a>
                          ) : (
                            entry.value
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
              </div>
            ) : null}
            {partner.applicationNote &&
            partner.applicationNote.trim() !== (data.profile?.bio ?? "").trim() ? (
              <div>
                <div className="text-xs font-medium text-muted-foreground">
                  {t("applicationNote")}
                </div>
                <p className="mt-0.5 whitespace-pre-wrap">{partner.applicationNote}</p>
              </div>
            ) : null}
            {partner.requestedCode ? (
              <div>
                <div className="text-xs font-medium text-muted-foreground">
                  {t("requestedCode")}
                </div>
                <code className="mt-0.5 inline-block rounded border bg-muted px-2 py-0.5 font-mono text-xs">
                  {partner.requestedCode}
                </code>
              </div>
            ) : null}
            {partner.statusReason ? (
              <div>
                <div className="text-xs font-medium text-muted-foreground">{t("rejectReason")}</div>
                <p className="mt-0.5">{partner.statusReason}</p>
              </div>
            ) : null}
            <div>
              <div className="text-xs font-medium text-muted-foreground">{t("termsAccepted")}</div>
              <div className="mt-0.5 text-muted-foreground">
                {partner.termsAcceptedAt
                  ? formatDate(partner.termsAcceptedAt, locale, "UTC")
                  : tc("none")}
              </div>
            </div>
          </div>
          <div className="grid content-start gap-2.5">
            <div>
              <div className="text-xs font-medium text-muted-foreground">{t("payee")}</div>
              {data.payee ? (
                <div className="mt-0.5 whitespace-pre-wrap">
                  <span className="font-medium">{t(`payeeMethods.${data.payee.method}`)}</span>:{" "}
                  <span className="text-muted-foreground">
                    {data.payee.details ?? t("payeeUnreadable")}
                  </span>
                  {data.payee.legalName ? (
                    <div className="text-xs text-muted-foreground">
                      {t("legalName")}: {data.payee.legalName}
                    </div>
                  ) : null}
                  {data.payee.taxId ? (
                    <div className="text-xs text-muted-foreground">
                      {t("taxId")}: {data.payee.taxId}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="mt-0.5 text-muted-foreground">{t("payeeMissing")}</div>
              )}
            </div>
            {data.otherPrograms.length > 0 ? (
              <div>
                <div className="text-xs font-medium text-muted-foreground">
                  {t("otherPrograms")}
                </div>
                <div className="mt-0.5 flex flex-wrap gap-2">
                  {data.otherPrograms.map((other) => (
                    <Link
                      key={other.partnerId}
                      to="/admin/partners/$id"
                      params={{ id: other.partnerId }}
                      className="underline underline-offset-4"
                    >
                      {other.programName} ({other.status})
                    </Link>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </Card>

      {(() => {
        const operationalDetails = (
          <>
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
              </Card>

              <Card title={t("balances")}>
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
            </div>

            <Card title={t("ledger")} className="mt-4">
              <EntriesTable entries={data.entries} showPartner={false} />
            </Card>

            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <Card title={t("codes")}>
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
                    void run(() =>
                      addReferralCodeFn({ data: { id: partner.id, code: newCode } }),
                    ).then((code) => {
                      if (code) setNewCode("");
                    });
                  }}
                >
                  <Input
                    value={newCode}
                    onChange={(e) => setNewCode(e.target.value)}
                    placeholder="spring-launch"
                    aria-label={t("addCode")}
                  />
                  <Button
                    type="submit"
                    variant="outline"
                    loading={pending}
                    disabled={newCode.length < 2}
                  >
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
                  {program.couponId ? (
                    <Button
                      variant="outline"
                      loading={pending}
                      onClick={() =>
                        void run(() => createPromotionCodeFn({ data: { id: partner.id } }))
                      }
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
                          data: { id: partner.id, externalId: promoId.trim() },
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
                      loading={pending}
                      disabled={!promoId.startsWith("promo_")}
                    >
                      {t("mapPromotionCode")}
                    </Button>
                  </form>
                </div>
              </Card>
            </div>

            <div className="mt-4">
              <OverrideCard partnerId={partner.id} override={data.override} />
            </div>
          </>
        );

        return isPending ? (
          <details className="rounded-xl border bg-card p-5">
            <summary className="cursor-pointer text-sm font-medium text-muted-foreground hover:text-foreground">
              {t("moreDetails")}
            </summary>
            <div className="mt-4">{operationalDetails}</div>
          </details>
        ) : (
          operationalDetails
        );
      })()}

      <p className="mt-3 text-xs text-muted-foreground">
        {isPending
          ? t("appliedOn", { date: formatDate(partner.createdAt, locale, timeZone) })
          : t("joinedOn", { date: formatDate(partner.createdAt, locale, timeZone) })}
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
                ? {
                    type: "flat" as const,
                    amount: parseMajorUnits(flatAmount, flatCurrency) ?? 0,
                    currency: flatCurrency,
                  }
                : null,
          duration:
            durationKind === "fixed_months"
              ? { kind: "fixed_months" as const, months: Number(months) }
              : durationKind === ""
                ? null
                : { kind: durationKind },
          holdDays: holdDays === "" ? null : Number(holdDays),
        };
    void run(() => setPartnerOverrideFn({ data }), tc("saved"));
  }

  return (
    <Card title={t("override")}>
      <p className="mb-3 text-xs text-muted-foreground">{t("overrideHint")}</p>
      {/* One column per term: what is paid, for how long, and how long it is held. */}
      <div className="grid gap-4 md:grid-cols-3">
        <div className="grid content-start gap-3">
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
                  inputMode="decimal"
                  pattern="[0-9]+(\.[0-9]+)?"
                  placeholder="10.00"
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
          ) : null}
        </div>
        <div className="grid content-start gap-3">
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
          ) : null}
        </div>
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
        <Button variant="ghost" loading={pending} onClick={() => submit(true)}>
          {t("clearOverride")}
        </Button>
        <Button variant="outline" loading={pending} onClick={() => submit(false)}>
          {tc("save")}
        </Button>
      </div>
    </Card>
  );
}
