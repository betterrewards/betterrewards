import { parseCsv } from "@betterrewards/core";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Card, Field, nativeSelectClass } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { downloadCsv } from "~/lib/download";
import {
  guessImportMapping,
  hasRequiredColumns,
  importColumns,
  sampleImportCsv,
  type ImportColumnMapping,
  type ImportKind,
} from "~/lib/import-format";

/** A chosen file: its text, its headings, and which of them holds each field. */
export type ImportFile = { csvText: string; headers: string[]; mapping: ImportColumnMapping };

/**
 * The browser reads a file only to show its headings and guess the mapping; the server parses
 * the raw text again. Edits to the mapping survive edits to the rows below the headings.
 */
function toImportFile(kind: ImportKind, csvText: string, previous: ImportFile | null) {
  const { headers } = parseCsv(csvText);
  if (csvText.trim() === "") return null;
  const mapping =
    previous && previous.headers.join("\n") === headers.join("\n")
      ? previous.mapping
      : guessImportMapping(headers, kind);
  return { csvText, headers, mapping };
}

export const isImportFileReady = (kind: ImportKind, file: ImportFile) =>
  hasRequiredColumns(kind, file.mapping);

/** One of the files an import takes: choose or paste it, and check how its columns are read. */
export function ImportFileCard(props: {
  kind: ImportKind;
  file: ImportFile | null;
  onChange: (file: ImportFile | null) => void;
  /** Whose customer ids the sample shows. */
  providerId?: string;
  children?: ReactNode;
}) {
  const t = useTranslations("partners");
  const tc = useTranslations("common");
  const { kind, file, onChange } = props;
  const id = `import-${kind}`;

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
      case "discountCodes":
        return t("importFieldDiscountCodes");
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

  const columns = importColumns(kind);
  const used = new Set(Object.values(file?.mapping ?? {}));
  const ignored = file?.headers.filter((header) => header && !used.has(header)) ?? [];
  const ready = file !== null && isImportFileReady(kind, file);

  return (
    <Card title={kind === "partners" ? t("importPartnersFile") : t("importCustomersFile")}>
      <div className="grid gap-3">
        <p className="text-sm text-muted-foreground">
          {kind === "partners" ? t("importPartnersFileHint") : t("importCustomersFileHint")}
        </p>
        {props.children}
        <Field label={t("importFile")} htmlFor={`${id}-file`} hint={t("importFileHint")}>
          <Input
            id={`${id}-file`}
            type="file"
            accept=".csv,text/csv,text/plain"
            onChange={(e) => {
              const chosen = e.target.files?.[0];
              if (!chosen) return;
              void chosen.text().then((text) => onChange(toImportFile(kind, text, file)));
            }}
          />
        </Field>
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              downloadCsv(`${kind}-sample.csv`, sampleImportCsv(kind, props.providerId))
            }
          >
            {t("importSample")}
          </Button>
        </div>
        <Field label={t("importPaste")} htmlFor={`${id}-paste`}>
          <Textarea
            id={`${id}-paste`}
            rows={4}
            value={file?.csvText ?? ""}
            onChange={(e) => onChange(toImportFile(kind, e.target.value, file))}
            className="font-mono text-xs"
          />
        </Field>
        {file ? (
          <>
            {!ready ? (
              <p className="text-sm text-destructive" role="alert">
                {kind === "partners" ? t("importNeedsEmail") : t("importNeedsCustomer")}
              </p>
            ) : null}
            {/* Open when there is something to look at: a heading we could not place. */}
            <details className="rounded-md border p-3" open={!ready || ignored.length > 0}>
              <summary className="cursor-pointer text-sm font-medium">{t("importColumns")}</summary>
              <p className="mt-2 mb-3 text-sm text-muted-foreground">{t("importColumnsHint")}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {columns.map(({ field }) => (
                  <Field key={field} label={fieldLabel(field)} htmlFor={`${id}-col-${field}`}>
                    <select
                      id={`${id}-col-${field}`}
                      className={nativeSelectClass}
                      value={file.mapping[field] ?? ""}
                      onChange={(e) =>
                        onChange({
                          ...file,
                          mapping: { ...file.mapping, [field]: e.target.value },
                        })
                      }
                    >
                      <option value="">{t("importNotMapped")}</option>
                      {file.headers.filter(Boolean).map((header) => (
                        <option key={header} value={header}>
                          {header}
                        </option>
                      ))}
                    </select>
                  </Field>
                ))}
              </div>
              {ignored.length > 0 ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  {t("importIgnoredColumns", { columns: ignored.join(", ") })}
                </p>
              ) : null}
            </details>
          </>
        ) : null}
      </div>
    </Card>
  );
}
