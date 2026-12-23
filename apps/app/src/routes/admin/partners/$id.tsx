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
import { RiskFlagEvidence, RiskStatusBadge, riskKindKey } from "~/components/risk-hints";
import { CommissionTermsFields, type TermsDraft } from "~/components/commission-terms-fields";
import { formatCommissionRate, formatDate, useDisplayTimeZone } from "~/lib/format";
import { partnerShortLink } from "~/lib/links";
import {
  addReferralCodeFn,
  createPromotionCodeFn,
  getPartner,
  mapPromotionCodeFn,
  movePartnersFn,
  setPartnerOverrideFn,
  setPartnerStatusFn,
} from "~/server/fns/admin";

export const Route = createFileRoute("/admin/partners/$id")({
  loader: ({ params }) => getPartner({ data: { id: params.id } }),
  component: PartnerPage,
});

function PartnerPage() {
  const t = useTranslations("partners");
  const tr = useTranslations("risk");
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

      {data.openRiskFlags.length > 0 ? (
        <Card
          title={tr("title")}
          className="mb-4"
          actions={
            <Link
              to="/admin/partners/risk"
              search={{ view: "open" }}
              className="text-sm font-medium underline underline-offset-4 hover:text-foreground"
            >
              {tr("viewRiskPage")}
            </Link>
          }
        >
          <div className="grid grid-cols-1 gap-3">
            {data.openRiskFlags.map((flag) => {
              const kindKey = riskKindKey(flag.kind);
              return (
                <div key={flag.id} className="grid grid-cols-1 gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {kindKey ? <span className="text-sm font-medium">{tr(kindKey)}</span> : null}
                    <RiskStatusBadge status={flag.status} />
                  </div>
                  <RiskFlagEvidence flag={flag} />
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}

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
          <p className="text-sm text-muted-foreground">
            {partner.source ? t("profileElsewhere") : t("profileMissing")}
          </p>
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
              <GroupTermsCard
                partnerId={partner.id}
                groupId={partner.groupId}
                group={data.group}
                groupOverride={data.groupOverride}
                override={data.override}
                effective={data.effective}
                programGroups={data.programGroups}
              />
            </div>

            <div className="mt-4">
              <OverrideCard
                key={`${partner.id}-${JSON.stringify(data.override)}`}
                partnerId={partner.id}
                override={data.override}
                inherited={data.inherited}
              />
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
type Inherited = Awaited<ReturnType<typeof getPartner>>["inherited"];

/** The partner's current group (changeable here) and the terms in force, each with its source. */
function GroupTermsCard(props: {
  partnerId: string;
  groupId: string | null;
  group: Awaited<ReturnType<typeof getPartner>>["group"];
  groupOverride: Awaited<ReturnType<typeof getPartner>>["groupOverride"];
  override: Override;
  effective: Awaited<ReturnType<typeof getPartner>>["effective"];
  programGroups: Awaited<ReturnType<typeof getPartner>>["programGroups"];
}) {
  const t = useTranslations("partners");
  const tp = useTranslations("programs");
  const tc = useTranslations("common");
  const locale = useLocale();
  const { run, pending } = useAction();

  const source = (field: "rate" | "duration" | "holdDays") => {
    if (props.override?.[field] !== undefined) return t("fromPartner");
    if (props.groupOverride?.[field] !== undefined && props.group) {
      return t("fromGroup", { name: props.group.name });
    }
    return t("fromProgram");
  };
  const rows = [
    {
      label: tp("rate"),
      value: formatCommissionRate(props.effective.rate, locale),
      from: source("rate"),
      linked: props.override?.rate === undefined && props.groupOverride?.rate !== undefined,
    },
    {
      label: tp("duration"),
      value:
        props.effective.duration.kind === "first_payment"
          ? tp("firstPayment")
          : props.effective.duration.kind === "lifetime"
            ? tp("lifetime")
            : tp("monthsCount", { months: props.effective.duration.months }),
      from: source("duration"),
      linked: props.override?.duration === undefined && props.groupOverride?.duration !== undefined,
    },
    {
      label: tp("holdDays"),
      value: String(props.effective.holdDays),
      from: source("holdDays"),
      linked: props.override?.holdDays === undefined && props.groupOverride?.holdDays !== undefined,
    },
  ];

  return (
    <Card title={t("groupCard")}>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="grid content-start gap-2">
          <Field label={t("group")} htmlFor="partner-group">
            <select
              id="partner-group"
              className={nativeSelectClass}
              value={props.groupId ?? ""}
              disabled={pending}
              onChange={(event) =>
                void run(
                  () =>
                    movePartnersFn({
                      data: {
                        partnerIds: [props.partnerId],
                        groupId: event.target.value || null,
                      },
                    }),
                  tc("saved"),
                )
              }
            >
              <option value="">{t("noGroup")}</option>
              {props.programGroups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
          </Field>
          <p className="text-xs text-muted-foreground">{t("futurePaymentsOnly")}</p>
        </div>
        <div>
          <div className="mb-1.5 text-sm font-medium">{t("termsInForce")}</div>
          <dl className="grid gap-1.5 text-sm">
            {rows.map((row) => (
              <div key={row.label} className="flex flex-wrap items-baseline gap-x-2">
                <dt className="text-muted-foreground">{row.label}:</dt>
                <dd className="font-medium">{row.value}</dd>
                <dd className="text-xs text-muted-foreground">
                  {row.linked && props.group ? (
                    <>
                      {t("fromGroupPrefix")}{" "}
                      <Link to="/admin/partners/groups" className="underline underline-offset-4">
                        {props.group.name}
                      </Link>
                    </>
                  ) : (
                    row.from
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </Card>
  );
}

function OverrideCard(props: { partnerId: string; override: Override; inherited: Inherited }) {
  const t = useTranslations("partners");
  const tc = useTranslations("common");
  const { run, pending } = useAction();
  const [draft, setDraft] = useState<TermsDraft | null>(null);

  function submit(clear: boolean) {
    const data = clear
      ? { id: props.partnerId, rate: null, duration: null, holdDays: null }
      : draft
        ? { id: props.partnerId, ...draft }
        : null;
    if (!data) return;
    void run(() => setPartnerOverrideFn({ data }), tc("saved"));
  }

  return (
    <Card title={t("override")}>
      <p className="mb-3 text-xs text-muted-foreground">{t("overrideHint")}</p>
      <CommissionTermsFields
        initial={props.override}
        inherited={props.inherited}
        onDraft={setDraft}
      />
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{t("futurePaymentsOnly")}</p>
        <div className="flex gap-2">
          <Button variant="ghost" loading={pending} onClick={() => submit(true)}>
            {t("clearOverride")}
          </Button>
          <Button
            variant="outline"
            loading={pending}
            disabled={!draft}
            onClick={() => submit(false)}
          >
            {tc("save")}
          </Button>
        </div>
      </div>
    </Card>
  );
}
