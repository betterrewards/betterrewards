import {
  API_PAYOUT_PROVIDERS,
  type ApiPayoutProvider,
  channelForPayeeMethod,
  payoutChannel,
  perPayoutProvider,
} from "~/lib/payout-channels";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Check, Copy, Mail, RefreshCw, Send } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { en } from "~/i18n/messages";
import {
  Card,
  Empty,
  Money,
  PageHeader,
  PromptButton,
  StatusBadge,
  useAction,
} from "~/components/kit";
import { subNavClass, subNavItemClass } from "~/components/admin-sub-nav";
import { PayoutChannelsPanel } from "~/components/payout-channels-panel";
import { PayoutRulesCard } from "~/components/payout-rules-card";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { formatDate, formatMoney, useDisplayTimeZone } from "~/lib/format";
import {
  createPayoutBatchFn,
  payPartnerNowFn,
  executeBatchPayoutsFn,
  getPayouts,
  markBatchPaidFn,
  markPayoutFailedFn,
  markPayoutPaidFn,
  remindMissingPayoutMethodsFn,
  syncPayoutStatusFn,
} from "~/server/fns/admin";

/**
 * Copies a value to paste into PayPal or a bank. Shows the value as a chip, or with `iconOnly`
 * just the icon, for an amount already shown beside it.
 */
function CopyInline({
  value,
  label,
  iconOnly,
}: {
  value: string;
  label: string;
  iconOnly?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className={
        iconOnly
          ? "inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          : "inline-flex cursor-pointer items-center gap-1 rounded border bg-muted/50 px-1.5 py-0.5 font-mono text-xs text-foreground transition-colors hover:bg-muted"
      }
    >
      {iconOnly ? null : <span className="max-w-52 truncate">{value}</span>}
      {copied ? (
        <Check className="size-3 flex-none text-success-foreground" aria-hidden />
      ) : (
        <Copy className="size-3 flex-none text-muted-foreground" aria-hidden />
      )}
    </button>
  );
}

/** Currencies with pending payouts to partners who chose PayPal: one PayPal file each. */
const paypalCurrencies = (
  rows: readonly { currency: string; status: string; payoutMethod: string | null }[],
): string[] => [
  ...new Set(
    rows
      .filter((row) => row.status === "pending" && row.payoutMethod === "paypal")
      .map((row) => row.currency),
  ),
];

function summarizeTotals(rows: readonly { currency: string; amount: number }[]) {
  const totals = new Map<string, number>();
  for (const row of rows) {
    totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.amount);
  }
  return [...totals.entries()].map(([currency, amount]) => ({ currency, amount }));
}

const isMethodKey = (method: string): method is keyof typeof en.portal.methods =>
  Object.hasOwn(en.portal.methods, method);

const TABS = ["batches", "channels", "rules"] as const;

export const Route = createFileRoute("/admin/payouts")({
  validateSearch: z.object({ tab: z.enum(TABS).optional() }),
  loader: () => getPayouts(),
  component: PayoutsPage,
});

function PayoutsPage() {
  const t = useTranslations("payouts");
  const tc = useTranslations("common");
  const tp = useTranslations("portal");
  const locale = useLocale();
  const timeZone = useDisplayTimeZone();
  const data = Route.useLoaderData();
  const { run, pending } = useAction();
  const { preview, providers } = data;
  const isOwner = data.viewerRole === "owner";

  const { tab = "batches" } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const [confirmSend, setConfirmSend] = useState<{
    batchId: string;
    provider: ApiPayoutProvider;
    mode: "sandbox" | "live";
    count: number;
    totals: { currency: string; amount: number }[];
    /** Payouts to an account that is new since the partner was last paid. */
    changed: { payoutId: string; partnerName: string; details: string | null; changedAt: Date }[];
  } | null>(null);
  const [changesChecked, setChangesChecked] = useState(false);

  const enabledProviders = perPayoutProvider((provider) => providers[provider].enabled);
  const enabledChannelLabels = API_PAYOUT_PROVIDERS.filter(
    (provider) => enabledProviders[provider],
  ).map((provider) => payoutChannel(provider).label);
  const readyTotals = summarizeTotals(preview.ready);
  const readyPartnerCount = new Set(preview.ready.map((row) => row.partnerId)).size;
  const heldRows = [...preview.missingMethod, ...preview.belowMinimum];
  const heldTotals = summarizeTotals(heldRows);
  const missingPartnerCount = new Set(preview.missingMethod.map((row) => row.partnerId)).size;
  const belowMinimumPartnerCount = new Set(preview.belowMinimum.map((row) => row.partnerId)).size;

  return (
    <>
      <PageHeader title={t("title")} />
      <div role="group" aria-label={t("title")} className={subNavClass}>
        {TABS.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={tab === value}
            data-status={tab === value ? "active" : undefined}
            className={subNavItemClass}
            onClick={() =>
              void navigate({ search: value === "batches" ? {} : { tab: value }, replace: true })
            }
          >
            {t(`tabs.${value}`)}
            {value === "channels" && enabledChannelLabels.length > 0 ? (
              <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                {enabledChannelLabels.join(" + ")}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {tab === "channels" ? (
        <PayoutChannelsPanel providers={providers} isOwner={isOwner} />
      ) : tab === "rules" ? (
        <PayoutRulesCard rules={data.rules} isOwner={isOwner} />
      ) : (
        <>
          <Card title={t("payable")} className="mb-4">
            {preview.ready.length + heldRows.length === 0 ? (
              <Empty>{t("nothingPayable")}</Empty>
            ) : (
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="flex flex-wrap gap-6">
                  <div>
                    <div className="text-xs font-medium text-muted-foreground">
                      {t("readySummaryLabel")}
                    </div>
                    {readyTotals.length === 0 ? (
                      <div className="mt-1 text-sm text-muted-foreground">
                        {t("partnerCount", { count: 0 })}
                      </div>
                    ) : (
                      <ul className="mt-1 grid gap-0.5 text-sm">
                        {readyTotals.map((row) => (
                          <li key={row.currency}>
                            <Money
                              amount={row.amount}
                              currency={row.currency}
                              className="type-section"
                            />{" "}
                            <span className="text-muted-foreground">
                              · {t("partnerCount", { count: readyPartnerCount })}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  {heldTotals.length > 0 ? (
                    <div className="border-l pl-6">
                      <div className="text-xs font-medium text-destructive">
                        {t("heldSummaryLabel")}
                      </div>
                      <ul className="mt-1 grid gap-0.5 text-sm">
                        {heldTotals.map((row) => (
                          <li key={row.currency}>
                            <Money
                              amount={row.amount}
                              currency={row.currency}
                              className="type-section text-muted-foreground"
                            />
                          </li>
                        ))}
                      </ul>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {[
                          missingPartnerCount > 0
                            ? t("heldMissingSummary", { count: missingPartnerCount })
                            : null,
                          belowMinimumPartnerCount > 0
                            ? t("heldBelowSummary", { count: belowMinimumPartnerCount })
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  {missingPartnerCount > 0 ? (
                    <Button
                      variant="outline"
                      loading={pending}
                      onClick={() =>
                        void run(
                          () => remindMissingPayoutMethodsFn(),
                          t("remindedToast", { count: missingPartnerCount }),
                        )
                      }
                    >
                      <Mail className="size-4" aria-hidden />
                      {t("remindAllMissing", { count: missingPartnerCount })}
                    </Button>
                  ) : null}
                  <Button
                    loading={pending}
                    disabled={preview.ready.length === 0}
                    onClick={() =>
                      void run(
                        () => createPayoutBatchFn(),
                        t("batchCreatedToast", { count: preview.ready.length }),
                      )
                    }
                  >
                    {t("createBatch", { count: preview.ready.length })}
                  </Button>
                </div>
              </div>
            )}
            {preview.ready.length + preview.missingMethod.length + preview.belowMinimum.length >
            0 ? (
              <div className="mt-4">
                <div className="mb-1 text-xs font-medium">{t("previewTitle")}</div>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{tc("partner")}</TableHead>
                      <TableHead>{tc("program")}</TableHead>
                      <TableHead className="text-right">{tc("amount")}</TableHead>
                      <TableHead>{t("payoutState")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {[
                      ...preview.ready.map((row) => ({ ...row, key: "ready" as const })),
                      ...preview.missingMethod.map((row) => ({ ...row, key: "missing" as const })),
                      ...preview.belowMinimum.map((row) => ({ ...row, key: "below" as const })),
                    ].map((row) => (
                      <TableRow key={`${row.partnerId}:${row.currency}`}>
                        <TableCell>
                          {row.name}
                          <div className="text-xs text-muted-foreground">{row.email}</div>
                          {"hasOpenRiskHint" in row && row.hasOpenRiskHint ? (
                            <Link
                              to="/admin/partners/risk"
                              search={{ view: "open" }}
                              className="text-xs font-medium text-warning-foreground underline underline-offset-4"
                            >
                              {t("riskHintLabel")}
                            </Link>
                          ) : null}
                          {"payeeChangedAt" in row && row.payeeChangedAt ? (
                            <div className="text-xs font-medium text-warning-foreground">
                              {t("payeeChangedLabel", {
                                date: formatDate(row.payeeChangedAt, locale, timeZone),
                              })}
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell>{row.programName}</TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <Money amount={row.amount} currency={row.currency} />
                            {row.key === "ready" ? (
                              <CopyInline
                                value={formatMoney(row.amount, row.currency, locale)}
                                label={t("copyAmount")}
                                iconOnly
                              />
                            ) : null}
                          </div>
                          {"estimate" in row && row.estimate ? (
                            <div className="text-xs text-muted-foreground">
                              ≈{" "}
                              <Money
                                amount={row.estimate.amount}
                                currency={row.estimate.currency}
                              />
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-sm">
                          {row.key === "ready" ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span>
                                {row.method && isMethodKey(row.method)
                                  ? tp(`methods.${row.method}`)
                                  : t("paidByYourSystem")}
                              </span>
                              {row.payoutDetails ? (
                                <CopyInline value={row.payoutDetails} label={t("copyDetails")} />
                              ) : null}
                            </div>
                          ) : row.key === "missing" ? (
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-destructive">{t("noMethod")}</span>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                loading={pending}
                                onClick={() =>
                                  void run(
                                    () =>
                                      remindMissingPayoutMethodsFn({
                                        data: { partnerId: row.partnerId },
                                      }),
                                    t("remindedToast", { count: 1 }),
                                  )
                                }
                              >
                                <Mail className="size-3.5" aria-hidden />
                                {t("remindPartner")}
                              </Button>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-muted-foreground">{t("belowMinimum")}</span>
                              {isOwner ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  loading={pending}
                                  onClick={() =>
                                    void run(
                                      () => payPartnerNowFn({ data: { partnerId: row.partnerId } }),
                                      t("batchCreatedToast", { count: 1 }),
                                    )
                                  }
                                >
                                  {t("payAnyway")}
                                </Button>
                              ) : null}
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : null}
            <p className="mt-3 text-xs text-muted-foreground">{t("confirmHint")}</p>
            {data.batches.some((batch) => paypalCurrencies(batch.payouts).length > 0) ? (
              <p className="mt-1 text-xs text-muted-foreground">{t("paypalCsvHint")}</p>
            ) : null}
          </Card>

          <h2 className="mb-2 text-sm font-medium">{t("batches")}</h2>
          {data.batches.length === 0 ? (
            <Card>
              <Empty>{t("empty")}</Empty>
            </Card>
          ) : (
            <div className="grid gap-4">
              {data.batches.map((batch) => {
                const eligibleByProvider = API_PAYOUT_PROVIDERS.map((provider) => ({
                  provider,
                  label: payoutChannel(provider).label,
                  mode: providers[provider].mode,
                  items: batch.payouts.filter(
                    (p) =>
                      p.status === "pending" &&
                      channelForPayeeMethod(p.payoutMethod, enabledProviders) === provider,
                  ),
                }));
                const submittedCount = batch.payouts.filter((p) => p.status === "submitted").length;

                return (
                  <Card
                    key={batch.id}
                    title={formatDate(batch.createdAt, locale, timeZone)}
                    actions={
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge state={batch.status} />
                        {isOwner
                          ? eligibleByProvider
                              .filter(({ items }) => items.length > 0)
                              .map(({ provider, label, mode, items }) => (
                                <Button
                                  key={provider}
                                  size="sm"
                                  variant="outline"
                                  loading={pending}
                                  onClick={() => {
                                    setChangesChecked(false);
                                    setConfirmSend({
                                      batchId: batch.id,
                                      provider,
                                      mode,
                                      count: items.length,
                                      totals: summarizeTotals(items),
                                      changed: items.flatMap((item) =>
                                        item.payeeChangedAt
                                          ? [
                                              {
                                                payoutId: item.id,
                                                partnerName: item.partnerName,
                                                details: item.payoutDetails,
                                                changedAt: item.payeeChangedAt,
                                              },
                                            ]
                                          : [],
                                      ),
                                    });
                                  }}
                                >
                                  <Send className="mr-1.5 size-3.5" aria-hidden />
                                  {t("payViaProvider", { provider: label, count: items.length })}
                                </Button>
                              ))
                          : null}
                        {submittedCount > 0 ? (
                          <Button
                            size="sm"
                            variant="outline"
                            loading={pending}
                            onClick={() =>
                              void run(() => syncPayoutStatusFn({ data: {} }), t("syncedToast"))
                            }
                          >
                            <RefreshCw className="mr-1.5 size-3.5" aria-hidden />
                            {t("syncSubmitted", { count: submittedCount })}
                          </Button>
                        ) : null}
                        <Button size="sm" variant="outline" asChild>
                          <a href={`/api/admin/payout-batches/${batch.id}/csv`}>
                            {t("downloadCsv")}
                          </a>
                        </Button>
                        {paypalCurrencies(batch.payouts).map((currency) => (
                          <Button key={currency} size="sm" variant="outline" asChild>
                            <a
                              href={`/api/admin/payout-batches/${batch.id}/paypal?currency=${currency}`}
                              title={t("paypalCsvHint")}
                            >
                              {t("paypalCsv", { currency: currency.toUpperCase() })}
                            </a>
                          </Button>
                        ))}
                        {batch.payouts.filter((payout) => payout.status === "pending").length >
                        1 ? (
                          <PromptButton
                            label={t("markAllPaid")}
                            title={t("markAllPaid")}
                            description={t("markAllHint")}
                            fieldLabel={t("reference")}
                            fieldPlaceholder={t("referencePlaceholder")}
                            variant="outline"
                            loading={pending}
                            onConfirm={(reference) =>
                              void run(
                                () =>
                                  markBatchPaidFn({
                                    data: { id: batch.id, reference: reference || null },
                                  }),
                                t("markedPaidToast"),
                              )
                            }
                          />
                        ) : null}
                      </div>
                    }
                  >
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{tc("partner")}</TableHead>
                          <TableHead className="text-right">{tc("amount")}</TableHead>
                          <TableHead>{tc("status")}</TableHead>
                          <TableHead className="text-right">{tc("actions")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {batch.payouts.map((payout) => (
                          <TableRow key={payout.id}>
                            <TableCell>
                              <div className="font-medium">{payout.partnerName}</div>
                              <div className="text-xs text-muted-foreground">
                                {payout.partnerEmail}
                              </div>
                              {payout.hasOpenRiskHint &&
                              (payout.status === "pending" || payout.status === "submitted") ? (
                                <Link
                                  to="/admin/partners/risk"
                                  search={{ view: "open" }}
                                  className="text-xs font-medium text-warning-foreground underline underline-offset-4"
                                >
                                  {t("riskHintLabel")}
                                </Link>
                              ) : null}
                              {payout.payeeChangedAt && payout.status === "pending" ? (
                                <div className="text-xs font-medium text-warning-foreground">
                                  {t("payeeChangedLabel", {
                                    date: formatDate(payout.payeeChangedAt, locale, timeZone),
                                  })}
                                </div>
                              ) : null}
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                                <span className="text-muted-foreground">
                                  {payout.payoutMethod
                                    ? tp(`methods.${payout.payoutMethod}`)
                                    : t("paidByYourSystem")}
                                </span>
                                {payout.payoutDetails ? (
                                  <CopyInline
                                    value={payout.payoutDetails}
                                    label={t("copyDetails")}
                                  />
                                ) : null}
                              </div>
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="flex items-center justify-end gap-1.5">
                                <Money amount={payout.amount} currency={payout.currency} />
                                {payout.status === "pending" ? (
                                  <CopyInline
                                    value={formatMoney(payout.amount, payout.currency, locale)}
                                    label={t("copyAmount")}
                                    iconOnly
                                  />
                                ) : null}
                              </div>
                              {payout.estimate ? (
                                <div className="text-xs text-muted-foreground">
                                  ≈{" "}
                                  <Money
                                    amount={payout.estimate.amount}
                                    currency={payout.estimate.currency}
                                  />
                                </div>
                              ) : null}
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <StatusBadge state={payout.status} />
                                {payout.provider && payout.provider !== "manual" ? (
                                  <span className="rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                                    {payout.provider}
                                    {payout.providerStatus ? ` · ${payout.providerStatus}` : ""}
                                  </span>
                                ) : null}
                              </div>
                              {payout.providerPayoutId ? (
                                <div className="mt-0.5 font-mono text-xs text-muted-foreground">
                                  {payout.providerPayoutId}
                                </div>
                              ) : null}
                              {payout.reference ? (
                                <span className="mt-0.5 block text-xs text-muted-foreground">
                                  {payout.reference}
                                </span>
                              ) : null}
                              {payout.error ? (
                                <span className="mt-0.5 block text-xs text-destructive">
                                  {payout.error}
                                </span>
                              ) : null}
                            </TableCell>
                            <TableCell className="text-right">
                              {payout.status === "pending" ? (
                                <div className="flex justify-end gap-1">
                                  <PromptButton
                                    label={t("markPaid")}
                                    title={t("markPaidTitle", { name: payout.partnerName })}
                                    description={t("markPaidHint")}
                                    confirmLabel={t("markPaidTitle", { name: payout.partnerName })}
                                    fieldLabel={t("reference")}
                                    fieldPlaceholder={t("referencePlaceholder")}
                                    singleLine
                                    variant="outline"
                                    loading={pending}
                                    onConfirm={(reference) =>
                                      void run(
                                        () =>
                                          markPayoutPaidFn({
                                            data: { id: payout.id, reference: reference || null },
                                          }),
                                        t("markedPaidToast"),
                                      )
                                    }
                                  />
                                  <PromptButton
                                    label={t("markFailed")}
                                    title={t("markFailedTitle", { name: payout.partnerName })}
                                    description={t("markFailedHint")}
                                    confirmLabel={t("markFailedConfirm", {
                                      name: payout.partnerName,
                                    })}
                                    fieldLabel={t("failureReason")}
                                    required
                                    variant="ghost"
                                    loading={pending}
                                    onConfirm={(error) =>
                                      void run(() =>
                                        markPayoutFailedFn({ data: { id: payout.id, error } }),
                                      )
                                    }
                                  />
                                </div>
                              ) : payout.status === "submitted" ? (
                                <div className="flex justify-end gap-1">
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    loading={pending}
                                    onClick={() =>
                                      void run(
                                        () => syncPayoutStatusFn({ data: { payoutId: payout.id } }),
                                        t("syncedToast"),
                                      )
                                    }
                                  >
                                    <RefreshCw className="mr-1 size-3" aria-hidden />
                                    {t("syncStatus")}
                                  </Button>
                                </div>
                              ) : (
                                <a
                                  href={`/api/payouts/${payout.id}/statement`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-xs underline underline-offset-4"
                                >
                                  {t("statement")}
                                </a>
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Owner two-step confirmation dialog before sending real/sandbox API payouts */}
      <Dialog
        open={confirmSend !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmSend(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirmSend
                ? t("confirmApiSendTitle", {
                    provider: payoutChannel(confirmSend.provider).label,
                    count: confirmSend.count,
                  })
                : ""}
            </DialogTitle>
            <DialogDescription>{t("confirmApiSendDesc")}</DialogDescription>
          </DialogHeader>
          {confirmSend ? (
            <div className="grid gap-3 rounded-lg bg-muted/50 p-3 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{t("modeLabel")}</span>
                <span
                  className={`rounded-sm px-2 py-0.5 text-xs font-medium ${
                    confirmSend.mode === "live"
                      ? "bg-destructive/15 text-destructive"
                      : "bg-muted text-foreground"
                  }`}
                >
                  {confirmSend.mode === "live" ? t("modeLiveWarning") : t("modeSandbox")}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{t("confirmCount")}</span>
                <span className="font-medium">{confirmSend.count}</span>
              </div>
              <div className="border-t pt-2">
                <div className="mb-1 text-xs text-muted-foreground">{t("confirmTotals")}</div>
                <ul className="grid gap-1">
                  {confirmSend.totals.map((row) => (
                    <li key={row.currency} className="font-medium">
                      <Money amount={row.amount} currency={row.currency} />
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}
          {confirmSend && confirmSend.changed.length > 0 ? (
            <div className="grid gap-2 rounded-lg border border-warning-foreground/40 p-3 text-sm">
              <div className="font-medium text-warning-foreground">{t("confirmChangedTitle")}</div>
              <p className="text-muted-foreground">{t("confirmChangedDesc")}</p>
              <ul className="grid gap-1">
                {confirmSend.changed.map((change) => (
                  <li key={change.payoutId}>
                    <span className="font-medium">{change.partnerName}</span>{" "}
                    <span className="text-muted-foreground">
                      {[change.details, formatDate(change.changedAt, locale, timeZone)]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </li>
                ))}
              </ul>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={changesChecked}
                  onChange={(event) => setChangesChecked(event.target.checked)}
                />
                {t("confirmChangedCheck")}
              </label>
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmSend(null)}>
              {tc("cancel")}
            </Button>
            <Button
              variant={confirmSend?.mode === "live" ? "destructive" : "default"}
              loading={pending}
              disabled={!confirmSend || (confirmSend.changed.length > 0 && !changesChecked)}
              onClick={() => {
                if (!confirmSend) return;
                const target = confirmSend;
                setConfirmSend(null);
                void run(
                  () =>
                    executeBatchPayoutsFn({
                      data: {
                        batchId: target.batchId,
                        provider: target.provider,
                        confirmedChanges: target.changed.map(({ payoutId, changedAt }) => ({
                          payoutId,
                          changedAt,
                        })),
                      },
                    }),
                  t("apiPayoutsSubmittedToast"),
                );
              }}
            >
              {t("confirmApiSendButton")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
