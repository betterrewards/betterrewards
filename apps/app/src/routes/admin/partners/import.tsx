import { importErrorsToCsv, type CommissionRule, type ImportRowError } from "@betterrewards/core";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { AdminPartnerTabs } from "~/components/admin-sub-nav";
import { CommissionTermsFields, type TermsDraft } from "~/components/commission-terms-fields";
import { DiscountLinks, useDiscountLinks } from "~/components/import-discount-links";
import { ImportFileCard, isImportFileReady, type ImportFile } from "~/components/import-file-card";
import { ImportPlatformCard } from "~/components/import-platform-card";
import { Card, Field, nativeSelectClass, PageHeader, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { downloadCsv } from "~/lib/download";
import type { ImportKind } from "~/lib/import-format";
import { getImportDataFn, previewImportFn, runImportFn } from "~/server/fns/admin";

export const Route = createFileRoute("/admin/partners/import")({
  loader: () => getImportDataFn(),
  component: ImportPage,
});

type Preview = Omit<Awaited<ReturnType<typeof previewImportFn>>, "legacyParams">;
type FileOutcome = NonNullable<Preview["partners"]>;
type RowAction = FileOutcome["rows"][number]["action"];

/** Problems listed on the page; the downloaded file has them all. */
const SHOWN_ERRORS = 20;

/** The import source that is files, next to the platforms' ids. */
const CSV = "csv";

const NO_TERMS: TermsDraft = { rate: null, duration: null, holdDays: null };

function ImportPage() {
  const t = useTranslations("partners");
  const tc = useTranslations("common");
  const data = Route.useLoaderData();
  const { run, pending } = useAction();

  const activePrograms = data.programs.filter((program) => program.status === "active");
  const [programId, setProgramId] = useState(activePrograms[0]?.id ?? data.programs[0]?.id ?? "");
  const [providerId, setProviderId] = useState(data.customerProviders[0]?.id ?? "stripe");
  /** Where to import from: files, or a platform by its id. */
  const [sourceId, setSourceId] = useState(CSV);
  const [apiKey, setApiKey] = useState("");
  const [partnersFile, setPartnersFile] = useState<ImportFile | null>(null);
  const [customersFile, setCustomersFile] = useState<ImportFile | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Preview | null>(null);
  /** Terms of the groups the import creates, by name; null while a field is invalid. */
  const [groupTerms, setGroupTerms] = useState<Record<string, TermsDraft | null>>({});
  const [sendEmails, setSendEmails] = useState(false);
  const [legacyParams, setLegacyParams] = useState("");
  const discounts = useDiscountLinks();

  const program = data.programs.find((row) => row.id === programId);
  const platform = data.platforms.find(({ id }) => id === sourceId);
  const canImportCustomers = data.customerProviders.length > 0;

  // Counts changes to the input: a preview that answers an older input is dropped.
  const inputVersion = useRef(0);
  /** Every change to what would be imported goes through here: the preview no longer holds. */
  const changing =
    <T,>(change: (value: T) => void) =>
    (value: T) => {
      inputVersion.current += 1;
      setPreview(null);
      change(value);
    };

  const setGroupDraft = useCallback((name: string, draft: TermsDraft | null) => {
    setGroupTerms((previous) => ({ ...previous, [name]: draft }));
  }, []);

  const canPreview =
    programId !== "" &&
    (platform
      ? apiKey.trim() !== ""
      : (partnersFile !== null || customersFile !== null) &&
        (partnersFile === null || isImportFileReady("partners", partnersFile)) &&
        (customersFile === null || isImportFileReady("customers", customersFile)));

  const input = {
    programId,
    source: platform
      ? {
          type: "platform" as const,
          platform: platform.id,
          apiKey,
          provider: canImportCustomers ? providerId : null,
        }
      : {
          type: "csv" as const,
          partners: partnersFile && {
            csvText: partnersFile.csvText,
            mapping: partnersFile.mapping,
          },
          customers: customersFile && {
            csvText: customersFile.csvText,
            mapping: customersFile.mapping,
            provider: providerId,
          },
        },
  };

  const showPreview = () => {
    const version = inputVersion.current;
    void run(() => previewImportFn({ data: input })).then((value) => {
      if (!value || version !== inputVersion.current) return;
      setPreview(value);
      // The platform knows its own link parameters; what someone typed here stays.
      setLegacyParams((typed) => typed || value.legacyParams.join(", "));
    });
  };

  const missingGroups = preview?.missingGroups ?? [];
  const newGroups = missingGroups.flatMap(({ name }) => {
    const draft = name in groupTerms ? groupTerms[name] : NO_TERMS;
    return draft ? [{ name, ...draft }] : [];
  });

  const doImport = () => {
    void run(() =>
      runImportFn({
        data: {
          ...input,
          newGroups,
          sendApprovalEmails: preview?.partners != null && sendEmails,
          legacyParams: legacyParams.split(/[\s,]+/).filter(Boolean),
        },
      }),
    ).then((value) => {
      if (!value) return;
      setResult(value);
      setPreview(null);
      setApiKey("");
      if (data.linksDiscountCodes) void discounts.start(programId, value.discountCodes);
    });
  };

  const startOver = () => {
    setResult(null);
    setPartnersFile(null);
    setCustomersFile(null);
    setGroupTerms({});
  };

  const partnerChanges =
    (preview?.partners?.counts.created ?? 0) + (preview?.partners?.counts.codesAdded ?? 0);
  const customerChanges = preview?.customers?.counts.created ?? 0;
  const discountChanges = data.linksDiscountCodes
    ? (preview?.partners?.counts.discountCodes ?? 0)
    : 0;
  const nothingToDo = partnerChanges + customerChanges + discountChanges === 0;
  const importLabel =
    partnerChanges > 0 && customerChanges > 0
      ? t("importBothButton", { partners: partnerChanges, customers: customerChanges })
      : customerChanges > 0
        ? t("importCustomersButton", { count: customerChanges })
        : partnerChanges > 0 || discountChanges === 0
          ? t("importPartnersButton", { count: partnerChanges })
          : t("importDiscountsButton", { count: discountChanges });

  const providerSelect = canImportCustomers ? (
    <Field label={t("importProvider")} htmlFor="import-provider" required>
      <select
        id="import-provider"
        className={nativeSelectClass}
        value={providerId}
        onChange={(e) =>
          changing((id: string) => {
            const chosen = data.customerProviders.find((provider) => provider.id === id);
            if (chosen) setProviderId(chosen.id);
          })(e.target.value)
        }
      >
        {data.customerProviders.map((provider) => (
          <option key={provider.id} value={provider.id}>
            {provider.label}
          </option>
        ))}
      </select>
    </Field>
  ) : null;

  return (
    <>
      <PageHeader title={t("importTitle")} />
      <AdminPartnerTabs openRiskCount={data.openRiskHints} />

      <div className="grid grid-cols-1 gap-4">
        {result ? (
          <Card title={t("importDone")}>
            <div className="grid gap-6">
              <Outcome plan={result} platform={platform?.name ?? null} done />
              {!data.linksDiscountCodes ? <NoDiscountProvider plan={result} /> : null}
              {discounts.progress ? (
                <DiscountLinks
                  progress={discounts.progress}
                  onResume={() => void discounts.resume()}
                />
              ) : null}
              <div className="border-t pt-4 text-sm">
                <h3 className="font-medium">{t("importNextTitle")}</h3>
                <ol className="mt-2 grid list-decimal gap-2 pl-5 text-muted-foreground">
                  <li>
                    {t("importNextInstall")}{" "}
                    <Link to="/admin/install" className="underline underline-offset-2">
                      {t("importNextInstallLink")}
                    </Link>
                  </li>
                  <li>{t("importNextAgain")}</li>
                  <li>{t("importNextDisconnect")}</li>
                  <li>{t("importNextSettle")}</li>
                </ol>
              </div>
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={startOver}
                  disabled={discounts.progress?.running ?? false}
                >
                  {t("importStartOver")}
                </Button>
              </div>
            </div>
          </Card>
        ) : (
          <>
            <p className="max-w-2xl text-sm text-muted-foreground">{t("importIntro")}</p>
            <Card>
              <div className="grid gap-3">
                <Field label={t("importSource")} htmlFor="import-source" required>
                  <select
                    id="import-source"
                    className={nativeSelectClass}
                    value={sourceId}
                    onChange={(e) => {
                      changing(setSourceId)(e.target.value);
                      setApiKey("");
                      // What the last platform filled in says nothing about this one.
                      setLegacyParams("");
                    }}
                  >
                    <option value={CSV}>{t("importSourceCsv")}</option>
                    {data.platforms.map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </Field>
                {data.programs.length > 1 ? (
                  <Field label={tc("program")} htmlFor="import-program" required>
                    <select
                      id="import-program"
                      className={nativeSelectClass}
                      value={programId}
                      onChange={(e) => changing(setProgramId)(e.target.value)}
                    >
                      {data.programs.map((row) => (
                        <option key={row.id} value={row.id}>
                          {row.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                ) : null}
              </div>
            </Card>

            {platform ? (
              <ImportPlatformCard
                platform={platform}
                apiKey={apiKey}
                onApiKey={changing(setApiKey)}
              >
                {providerSelect ?? (
                  <p className="text-sm text-muted-foreground">{t("importProviderNone")}</p>
                )}
              </ImportPlatformCard>
            ) : (
              <>
                <ImportFileCard
                  kind="partners"
                  file={partnersFile}
                  onChange={changing(setPartnersFile)}
                />
                {canImportCustomers ? (
                  <ImportFileCard
                    kind="customers"
                    file={customersFile}
                    onChange={changing(setCustomersFile)}
                    providerId={providerId}
                  >
                    {providerSelect}
                  </ImportFileCard>
                ) : (
                  <Card title={t("importCustomersFile")}>
                    <p className="text-sm text-muted-foreground">{t("importProviderNone")}</p>
                  </Card>
                )}
              </>
            )}

            <div className="flex justify-end">
              <Button
                type="button"
                variant={preview ? "outline" : "default"}
                onClick={showPreview}
                loading={pending}
                disabled={!canPreview}
              >
                {t("importPreviewButton")}
              </Button>
            </div>
          </>
        )}

        {preview && !result ? (
          <Card title={t("importPreviewTitle")}>
            <div className="grid grid-cols-1 gap-6">
              <p className="text-sm text-muted-foreground">{t("importPreviewHint")}</p>
              <Outcome plan={preview} platform={platform?.name ?? null} />
              {!data.linksDiscountCodes ? <NoDiscountProvider plan={preview} /> : null}

              {program && missingGroups.length > 0 ? (
                <div className="grid gap-3 border-t pt-4">
                  <div>
                    <h3 className="text-sm font-medium">{t("importGroupsTitle")}</h3>
                    <p className="text-sm text-muted-foreground">{t("importGroupsHint")}</p>
                  </div>
                  {missingGroups.map((group) => (
                    <NewGroupTerms
                      key={group.name}
                      name={group.name}
                      partners={group.partners}
                      inherited={program.terms}
                      draft={groupTerms[group.name] ?? NO_TERMS}
                      onDraft={setGroupDraft}
                    />
                  ))}
                </div>
              ) : null}

              <div className="grid gap-3 border-t pt-4">
                {preview.partners ? (
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={sendEmails}
                      onChange={(e) => setSendEmails(e.target.checked)}
                    />
                    <span>
                      {t("importSendEmails")}
                      {preview.partners.counts.created > 0 ? (
                        <span className="block text-xs text-muted-foreground">
                          {t("importSendEmailsHint", { count: preview.partners.counts.created })}
                        </span>
                      ) : null}
                    </span>
                  </label>
                ) : null}
                {data.viewerRole === "owner" ? (
                  <Field
                    label={t("importLegacyParam")}
                    htmlFor="import-legacy"
                    hint={t("importLegacyHint")}
                  >
                    <Input
                      id="import-legacy"
                      value={legacyParams}
                      onChange={(e) => setLegacyParams(e.target.value)}
                      placeholder="ref"
                    />
                  </Field>
                ) : null}
                {nothingToDo ? (
                  <p className="text-sm text-muted-foreground">{t("importNothingToDo")}</p>
                ) : null}
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    type="button"
                    onClick={doImport}
                    loading={pending}
                    disabled={nothingToDo || newGroups.length < missingGroups.length}
                  >
                    {importLabel}
                  </Button>
                </div>
              </div>
            </div>
          </Card>
        ) : null}
      </div>
    </>
  );
}

/** A group the file names and the program lacks: its terms are chosen before it is created. */
function NewGroupTerms(props: {
  name: string;
  partners: number;
  inherited: CommissionRule;
  draft: TermsDraft;
  onDraft: (name: string, draft: TermsDraft | null) => void;
}) {
  const t = useTranslations("partners");
  const { name, draft, onDraft } = props;
  const change = useCallback((next: TermsDraft | null) => onDraft(name, next), [name, onDraft]);
  return (
    <fieldset className="rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">
        {t("importGroupName", { name, count: props.partners })}
      </legend>
      <CommissionTermsFields
        initial={{
          ...(draft.rate ? { rate: draft.rate } : {}),
          ...(draft.duration ? { duration: draft.duration } : {}),
          ...(draft.holdDays !== null ? { holdDays: draft.holdDays } : {}),
        }}
        inherited={props.inherited}
        onDraft={change}
      />
    </fieldset>
  );
}

function NoDiscountProvider(props: { plan: Preview }) {
  const t = useTranslations("partners");
  const count = props.plan.partners?.counts.discountCodes ?? 0;
  return count > 0 ? (
    <p className="rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm">
      {t("importDiscountsNoProvider", { count })}
    </p>
  ) : null;
}

/** What a preview or a finished import says about each file: counts, first rows, problems. */
function Outcome(props: {
  plan: Preview;
  /** The platform the rows came from; null when they are lines of a file. */
  platform: string | null;
  done?: boolean;
}) {
  const t = useTranslations("partners");
  const { plan, platform, done = false } = props;
  return (["partners", "customers"] as const).map((kind) => {
    const file = plan[kind];
    if (!file) return null;
    const leftOut = plan.leftOut?.[kind] ?? 0;
    return (
      <section key={kind} className="grid gap-3" aria-labelledby={`import-outcome-${kind}`}>
        <h3 id={`import-outcome-${kind}`} className="text-sm font-medium">
          {kind === "partners" ? t("importPartnersFile") : t("importCustomersFile")}
        </h3>
        <FileCounts kind={kind} counts={file.counts} done={done} />
        {platform && leftOut > 0 ? (
          <p className="text-sm text-muted-foreground">
            {t(kind === "partners" ? "importLeftOutPartners" : "importLeftOutCustomers", {
              count: leftOut,
              name: platform,
            })}
          </p>
        ) : null}
        {!done && file.rows.length > 0 ? (
          <FirstRows rows={file.rows} showLines={platform === null} />
        ) : null}
        {file.errors.length > 0 ? (
          <FileErrors
            kind={kind}
            errors={file.errors}
            headers={file.headers}
            fromPlatform={platform !== null}
          />
        ) : null}
      </section>
    );
  });
}

function FileCounts(props: { kind: ImportKind; counts: FileOutcome["counts"]; done: boolean }) {
  const t = useTranslations("partners");
  const { kind, counts, done } = props;
  return (
    <div className="grid gap-1 text-sm">
      {kind === "partners" && counts.created > 0 ? (
        <p>
          {t(done ? "importDoneCountPartners" : "importCountPartners", { count: counts.created })}
        </p>
      ) : null}
      {kind === "customers" && counts.created > 0 ? (
        <p>
          {t(done ? "importDoneCountCustomers" : "importCountCustomers", {
            count: counts.created,
          })}
        </p>
      ) : null}
      {counts.codesAdded > 0 ? (
        <p>
          {t(done ? "importDoneCountCodesAdded" : "importCountCodesAdded", {
            count: counts.codesAdded,
          })}
        </p>
      ) : null}
      {!done && counts.discountCodes > 0 ? (
        <p>{t("importCountDiscountCodes", { count: counts.discountCodes })}</p>
      ) : null}
      {counts.unchanged > 0 ? (
        <p>
          {t(done ? "importDoneCountUnchanged" : "importCountUnchanged", {
            count: counts.unchanged,
          })}
        </p>
      ) : null}
      {counts.errors > 0 ? (
        <p>{t(done ? "importDoneCountErrors" : "importCountErrors", { count: counts.errors })}</p>
      ) : null}
      {counts.noFirstPaymentDate > 0 ? (
        <div className="mt-2 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2">
          <p className="font-medium">
            {t("importCountNoDate", { count: counts.noFirstPaymentDate })}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("importNoDateHint")}</p>
        </div>
      ) : null}
    </div>
  );
}

function FirstRows(props: { rows: FileOutcome["rows"]; showLines: boolean }) {
  const t = useTranslations("partners");
  const actionText = (action: RowAction): string => {
    switch (action) {
      case "create_partner":
        return t("importResultCreatePartner");
      case "create_customer":
        return t("importResultCreateCustomer");
      case "add_codes":
        return t("importResultAddCodes");
      default:
        return t("importResultUnchanged");
    }
  };
  return (
    <ul className="grid gap-1 text-sm">
      {props.rows.map((row) => (
        <li key={row.line} className="flex flex-wrap gap-x-2">
          {props.showLines ? (
            <span className="font-medium">
              {t("importLine")} {row.line}:
            </span>
          ) : null}
          <span className="min-w-0 break-all">{row.label}</span>
          <span className="text-muted-foreground">{actionText(row.action)}</span>
        </li>
      ))}
    </ul>
  );
}

function FileErrors(props: {
  kind: ImportKind;
  errors: ImportRowError[];
  headers: string[];
  /** Rows without a line anyone can look up: they are named by what they are about. */
  fromPlatform: boolean;
}) {
  const t = useTranslations("partners");
  const { kind, errors, headers, fromPlatform } = props;

  const errorText = (error: ImportRowError): string => {
    const value = error.detail ?? "";
    switch (error.code) {
      case "invalid_email":
        return t("importErrInvalidEmail");
      case "name_too_long":
        return t("importErrNameTooLong");
      case "missing_name":
        return t("importErrMissingName");
      case "invalid_code":
        return t("importErrInvalidCode", { value });
      case "code_taken":
        return t("importErrCodeTaken", { value });
      case "duplicate_in_file":
        return value ? t("importErrDuplicateCode", { value }) : t("importErrDuplicate");
      case "unknown_group":
        return t("importErrUnknownGroup", { value });
      case "invalid_group":
        return t("importErrInvalidGroup");
      case "invalid_commission":
        return fromPlatform
          ? t("importErrPlatformCommission", { value })
          : t("importErrInvalidCommission");
      case "duplicate_external_id":
        return t("importErrDuplicateExternalId", { value });
      case "invalid_external_id":
        return t("importErrInvalidExternalId");
      case "already_partner":
        return t("importErrAlreadyPartner");
      case "missing_customer_id":
        return fromPlatform ? t("importErrPlatformCustomerId") : t("importErrMissingCustomerId");
      case "invalid_customer_id":
        return t("importErrInvalidCustomerId");
      case "partner_not_found":
        return value
          ? t("importErrPartnerNotFoundValue", { value })
          : t("importErrPartnerNotFound");
      case "partner_skipped":
        return fromPlatform
          ? t("importErrPlatformPartnerSkipped")
          : t("importErrPartnerSkipped", { line: value });
      case "partner_wrong_program":
        return t("importErrPartnerWrongProgram");
      case "partner_mismatch":
        return t("importErrPartnerMismatch");
      case "partner_left":
        return t("importErrPartnerLeft");
      case "partner_pending":
        return t("importErrPartnerPending");
      case "partner_rejected":
        return t("importErrPartnerRejected");
      case "missing_partner":
        return t("importErrMissingPartner");
      case "customer_belongs_to_another":
        return t("importErrCustomerBelongsToAnother");
      case "invalid_date":
        return t("importErrInvalidDate");
      case "future_date":
        return t("importErrFutureDate");
      case "wrong_columns":
        return t("importErrWrongColumns");
      default:
        return error.message;
    }
  };

  return (
    <div className="grid gap-3">
      <ul className="grid gap-1 text-sm">
        {errors.slice(0, SHOWN_ERRORS).map((error) => (
          <li key={`${error.line}-${error.code}`}>
            <span className="font-medium break-all">
              {fromPlatform && error.label ? error.label : `${t("importLine")} ${error.line}`}:
            </span>{" "}
            {errorText(error)}
          </li>
        ))}
      </ul>
      {errors.length > SHOWN_ERRORS ? (
        <p className="text-xs text-muted-foreground">
          {t("importMoreErrors", { shown: SHOWN_ERRORS, count: errors.length })}
        </p>
      ) : null}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            downloadCsv(
              `${kind}-errors.csv`,
              importErrorsToCsv(
                headers,
                errors.map((error) => ({ ...error, message: errorText(error) })),
              ),
            )
          }
        >
          {t("importDownloadErrors")}
        </Button>
      </div>
    </div>
  );
}
