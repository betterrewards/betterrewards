import { guessColumnIndex, importErrorsToCsv, parseCsv } from "@betterrewards/core";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { AdminPartnerTabs } from "~/components/admin-sub-nav";
import { Card, Field, nativeSelectClass, PageHeader, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { getImportDataFn, importCsvFn, previewImportFn } from "~/server/fns/admin";
import type { ImportCounts, ImportKind, ImportRowError } from "~/server/services/import";
import type { PlannedAction } from "~/server/services/import";

export const Route = createFileRoute("/admin/partners/import")({
  loader: () => getImportDataFn(),
  component: ImportPage,
});

type Preview = Awaited<ReturnType<typeof previewImportFn>>;

const PARTNER_FIELDS = [
  { field: "name", aliases: ["name", "full name", "partner name", "contact"] },
  { field: "email", aliases: ["email", "e-mail", "email address", "partner email"] },
  { field: "codes", aliases: ["code", "codes", "referral code", "referral codes", "promo code"] },
  { field: "externalId", aliases: ["external id", "externalid", "partner id"] },
  { field: "group", aliases: ["group", "group name", "team"] },
  {
    field: "commission",
    aliases: ["commission", "commission %", "commission percent", "rate", "percent"],
  },
] as const;

const CUSTOMER_FIELDS = [
  {
    field: "customerId",
    aliases: ["customer id", "customerid", "customer", "stripe customer id", "customer_id"],
  },
  { field: "partnerEmail", aliases: ["partner email", "email", "partner e-mail"] },
  { field: "partnerCode", aliases: ["partner code", "referral code", "code", "via"] },
  {
    field: "firstPaymentDate",
    aliases: ["first payment date", "first payment", "first paid", "since"],
  },
] as const;

/** Problems listed on the page; the downloaded file has them all. */
const SHOWN_ERRORS = 20;

type FieldDef = (typeof PARTNER_FIELDS)[number] | (typeof CUSTOMER_FIELDS)[number];

const SAMPLE_CUSTOMER_IDS: Record<string, string> = {
  stripe: "cus_example123",
  paddle: "ctm_example123",
  polar: "00000000-0000-4000-8000-000000000001",
  creem: "cust_example123",
  dodo: "cus_example123",
};

function sampleCsv(kind: ImportKind, providerId: string): string {
  if (kind === "partners") {
    return [
      "name,email,codes,external id,group,commission %",
      "Ada Example,ada@example.com,ada-creator|ada-videos,ext-100,Core Creators,25",
      "Grace Example,grace@example.com,,,,",
      "",
    ].join("\r\n");
  }
  const customerId = SAMPLE_CUSTOMER_IDS[providerId] ?? "cus_example123";
  return [
    "customer id,partner email,partner code,first payment date",
    `${customerId},ada@example.com,,2024-03-15`,
    `${customerId.replace("123", "456")},,ada-creator,`,
    "",
  ].join("\r\n");
}

function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function ImportPage() {
  const t = useTranslations("partners");
  const tc = useTranslations("common");
  const data = Route.useLoaderData();
  const { run, pending } = useAction();

  const activePrograms = data.programs.filter((program) => program.status === "active");
  const [kind, setKind] = useState<ImportKind>("partners");
  const [programId, setProgramId] = useState(activePrograms[0]?.id ?? data.programs[0]?.id ?? "");
  const [providerId, setProviderId] = useState(data.customerProviders[0]?.id ?? "");
  const [csvText, setCsvText] = useState("");
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Preview | null>(null);
  const [sendEmails, setSendEmails] = useState(false);
  const [legacyParam, setLegacyParam] = useState("");

  // The browser parses only to show the headings and guess the mapping; the server re-parses
  // the raw text and re-validates the mapping before anything is planned or written.
  const parsed = useMemo(() => parseCsv(csvText), [csvText]);
  const headersKey = parsed.headers.join("\n");
  useEffect(() => {
    if (parsed.headers.length === 0) return;
    const fields: readonly FieldDef[] = kind === "partners" ? PARTNER_FIELDS : CUSTOMER_FIELDS;
    const guessed: Record<string, string> = {};
    // One column answers one field, so a guess never offers a mapping the server refuses.
    const free = [...parsed.headers];
    for (const def of fields) {
      const index = guessColumnIndex(free, def.aliases);
      guessed[def.field] = index >= 0 ? (free[index] ?? "") : "";
      if (index >= 0) free[index] = "";
    }
    setMapping(guessed);
    // Only a new file or a new kind re-guesses; edits to the mapping itself must survive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [headersKey, kind]);

  const fields: readonly FieldDef[] = kind === "partners" ? PARTNER_FIELDS : CUSTOMER_FIELDS;
  // Counts changes to the input: a preview that answers an older input is dropped.
  const inputVersion = useRef(0);
  const clearOutcome = () => {
    inputVersion.current += 1;
    setPreview(null);
    setResult(null);
  };
  const changeKind = (value: ImportKind) => {
    setKind(value);
    clearOutcome();
  };
  const changeProgram = (value: string) => {
    setProgramId(value);
    clearOutcome();
  };
  const changeProvider = (value: string) => {
    setProviderId(value);
    clearOutcome();
  };
  const changeCsv = (value: string) => {
    setCsvText(value);
    clearOutcome();
  };
  const changeMapping = (field: string, header: string) => {
    setMapping((prev) => ({ ...prev, [field]: header }));
    clearOutcome();
  };

  const mappingPayload = useMemo(() => {
    const payload: Record<string, string | null> = {};
    for (const def of fields) {
      const header = mapping[def.field] ?? "";
      payload[def.field] = header || null;
    }
    return payload;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapping, kind]);

  const canPreview =
    csvText.trim() !== "" &&
    programId !== "" &&
    parsed.headers.length > 0 &&
    (kind === "partners" || providerId !== "");

  const fieldLabel = (field: string): string => {
    switch (field) {
      case "name":
        return tc("name");
      case "email":
        return tc("email");
      case "codes":
        return t("importFieldCodes");
      case "externalId":
        return t("externalId");
      case "group":
        return t("group");
      case "commission":
        return t("importFieldCommission");
      case "customerId":
        return t("importFieldCustomerId");
      case "partnerEmail":
        return t("importFieldPartnerEmail");
      case "partnerCode":
        return t("importFieldPartnerCode");
      case "firstPaymentDate":
        return t("importFieldFirstPaymentDate");
      default:
        return field;
    }
  };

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
        return value ? t("importErrInvalidCodeValue", { value }) : t("importErrInvalidCode");
      case "code_taken":
        return value ? t("importErrCodeTakenValue", { value }) : t("importErrCodeTaken");
      case "duplicate_in_file":
        return t("importErrDuplicate");
      case "unknown_group":
        return value ? t("importErrUnknownGroupValue", { value }) : t("importErrUnknownGroup");
      case "invalid_commission":
        return t("importErrInvalidCommission");
      case "duplicate_external_id":
        return value
          ? t("importErrDuplicateExternalIdValue", { value })
          : t("importErrDuplicateExternalId");
      case "invalid_external_id":
        return t("importErrInvalidExternalId");
      case "missing_customer_id":
        return t("importErrMissingCustomerId");
      case "invalid_customer_id":
        return t("importErrInvalidCustomerId");
      case "partner_not_found":
        return t("importErrPartnerNotFound");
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

  const actionText = (action: PlannedAction): string => {
    switch (action.type) {
      case "create_partner":
        return t("importResultCreatePartner");
      case "create_customer":
        return t("importResultCreateCustomer");
      case "add_codes":
        return t("importResultAddCodes");
      case "unchanged_partner":
      case "unchanged_customer":
        return t("importResultUnchanged");
      default:
        return t("importResultUnchanged");
    }
  };

  const showPreview = () => {
    const version = inputVersion.current;
    void run(() =>
      previewImportFn({
        data: {
          kind,
          programId,
          provider: kind === "customers" ? providerId : null,
          csvText,
          mapping: mappingPayload,
        },
      }),
    ).then((value) => {
      if (value && version === inputVersion.current) {
        setPreview(value);
        setResult(null);
      }
    });
  };

  const doImport = () => {
    void run(() =>
      importCsvFn({
        data: {
          kind,
          programId,
          provider: kind === "customers" ? providerId : null,
          csvText,
          mapping: mappingPayload,
          sendApprovalEmails: kind === "partners" && sendEmails,
          legacyParam: legacyParam.trim() || null,
        },
      }),
    ).then((value) => {
      if (value) {
        setResult(value);
        setPreview(null);
      }
    });
  };

  const outcome: Preview | null = result ?? preview;
  const counts: ImportCounts | null = outcome?.counts ?? null;
  const changes =
    counts === null ? 0 : kind === "partners" ? counts.created + counts.codesAdded : counts.created;

  const countsBlock = (done: boolean) =>
    counts ? (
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
        {kind === "partners" && counts.codesAdded > 0 ? (
          <p>
            {t(done ? "importDoneCountCodesAdded" : "importCountCodesAdded", {
              count: counts.codesAdded,
            })}
          </p>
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
        {kind === "customers" && counts.noFirstPaymentDate > 0 ? (
          <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-800 dark:bg-amber-950/40">
            <p className="font-medium">
              {t("importCountNoDate", { count: counts.noFirstPaymentDate })}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">{t("importNoDateHint")}</p>
          </div>
        ) : null}
      </div>
    ) : null;

  const errorsBlock =
    outcome && outcome.errors.length > 0 ? (
      <div className="grid gap-3">
        <ul className="grid gap-1 text-sm">
          {outcome.errors.slice(0, SHOWN_ERRORS).map((error) => (
            <li key={`${error.line}-${error.code}`}>
              <span className="font-medium">
                {t("importLine")} {error.line}:
              </span>{" "}
              {errorText(error)}
            </li>
          ))}
        </ul>
        {outcome.errors.length > SHOWN_ERRORS ? (
          <p className="text-xs text-muted-foreground">
            {t("importMoreErrors", { shown: SHOWN_ERRORS, count: outcome.errors.length })}
          </p>
        ) : null}
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              downloadText(
                "import-errors.csv",
                importErrorsToCsv(
                  outcome.headers,
                  outcome.errors.map((e) => ({
                    line: e.line,
                    message: errorText(e),
                    cells: e.cells,
                  })),
                ),
              )
            }
          >
            {t("importDownloadErrors")}
          </Button>
        </div>
      </div>
    ) : null;

  return (
    <>
      <PageHeader title={t("importTitle")} />
      <AdminPartnerTabs openRiskCount={data.openRiskHints} />
      <p className="mb-4 max-w-2xl text-sm text-muted-foreground">{t("importIntro")}</p>

      <div className="grid grid-cols-1 gap-4">
        <Card>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("importKind")} htmlFor="import-kind" required>
              <select
                id="import-kind"
                className={nativeSelectClass}
                value={kind}
                onChange={(e) =>
                  changeKind(e.target.value === "customers" ? "customers" : "partners")
                }
              >
                <option value="partners">{t("importKindPartners")}</option>
                <option value="customers">{t("importKindCustomers")}</option>
              </select>
            </Field>
            <Field label={tc("program")} htmlFor="import-program" required>
              <select
                id="import-program"
                className={nativeSelectClass}
                value={programId}
                onChange={(e) => changeProgram(e.target.value)}
              >
                {data.programs.map((program) => (
                  <option key={program.id} value={program.id}>
                    {program.name}
                  </option>
                ))}
              </select>
            </Field>
            {kind === "customers" ? (
              data.customerProviders.length > 0 ? (
                <Field label={t("importProvider")} htmlFor="import-provider" required>
                  <select
                    id="import-provider"
                    className={nativeSelectClass}
                    value={providerId}
                    onChange={(e) => changeProvider(e.target.value)}
                  >
                    {data.customerProviders.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.label}
                      </option>
                    ))}
                  </select>
                </Field>
              ) : (
                <p className="text-sm text-muted-foreground sm:col-span-2">
                  {t("importProviderNone")}
                </p>
              )
            ) : null}
          </div>
        </Card>

        <Card>
          <div className="grid gap-3">
            <Field label={t("importFile")} htmlFor="import-file" hint={t("importFileHint")}>
              <Input
                id="import-file"
                type="file"
                accept=".csv,text/csv,text/plain"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  void file.text().then((text) => changeCsv(text));
                }}
              />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  downloadText(
                    kind === "partners" ? "partners-sample.csv" : "customers-sample.csv",
                    sampleCsv(kind, providerId),
                  )
                }
              >
                {t("importSample")}
              </Button>
            </div>
            <Field label={t("importPaste")} htmlFor="import-paste">
              <Textarea
                id="import-paste"
                rows={6}
                value={csvText}
                onChange={(e) => changeCsv(e.target.value)}
                className="font-mono text-xs"
              />
            </Field>
          </div>
        </Card>

        {parsed.headers.length > 0 ? (
          <Card title={t("importColumns")}>
            <p className="mb-3 text-sm text-muted-foreground">{t("importColumnsHint")}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {fields.map((def) => (
                <Field
                  key={def.field}
                  label={fieldLabel(def.field)}
                  htmlFor={`import-col-${def.field}`}
                >
                  <select
                    id={`import-col-${def.field}`}
                    className={nativeSelectClass}
                    value={mapping[def.field] ?? ""}
                    onChange={(e) => changeMapping(def.field, e.target.value)}
                  >
                    <option value="">{t("importNotMapped")}</option>
                    {parsed.headers.map((header) => (
                      <option key={header} value={header}>
                        {header}
                      </option>
                    ))}
                  </select>
                </Field>
              ))}
            </div>
            <div className="mt-4 flex justify-end">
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
          </Card>
        ) : null}

        {preview && !result ? (
          <Card title={t("importPreviewTitle")}>
            <div className="grid grid-cols-1 gap-4">
              <p className="text-sm text-muted-foreground">{t("importPreviewHint")}</p>
              {countsBlock(false)}
              {/* The first rows that will be handled; every problem is listed below them. */}
              {preview.rows.some((row) => row.action) ? (
                <ul className="grid gap-1 text-sm">
                  {preview.rows
                    .flatMap((row) => (row.action ? [row] : []))
                    .slice(0, 10)
                    .map((row) => (
                      <li key={row.line} className="flex flex-wrap gap-x-2">
                        <span className="font-medium">
                          {t("importLine")} {row.line}:
                        </span>
                        <span className="min-w-0 break-all">{row.label}</span>
                        <span className="text-muted-foreground">
                          {row.action ? actionText(row.action) : null}
                        </span>
                      </li>
                    ))}
                </ul>
              ) : null}
              {errorsBlock}
              <div className="grid gap-3 border-t pt-4">
                {kind === "partners" ? (
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={sendEmails}
                      onChange={(e) => setSendEmails(e.target.checked)}
                    />
                    <span>
                      {t("importSendEmails")}
                      {preview.counts.created > 0 ? (
                        <span className="block text-xs text-muted-foreground">
                          {t("importSendEmailsHint", { count: preview.counts.created })}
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
                      value={legacyParam}
                      onChange={(e) => setLegacyParam(e.target.value)}
                      placeholder="ref"
                    />
                  </Field>
                ) : null}
                {changes === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("importNothingToDo")}</p>
                ) : null}
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    type="button"
                    onClick={doImport}
                    loading={pending}
                    disabled={changes === 0}
                  >
                    {kind === "partners"
                      ? t("importPartnersButton", { count: changes })
                      : t("importCustomersButton", { count: changes })}
                  </Button>
                </div>
              </div>
            </div>
          </Card>
        ) : null}

        {result ? (
          <Card title={t("importDone")}>
            <div className="grid gap-4">
              {countsBlock(true)}
              {errorsBlock}
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setResult(null);
                    setCsvText("");
                    setMapping({});
                  }}
                >
                  {t("importStartOver")}
                </Button>
              </div>
            </div>
          </Card>
        ) : null}
      </div>
    </>
  );
}
