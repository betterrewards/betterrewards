import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";
import { AdminProgramTabs } from "~/components/admin-sub-nav";
import {
  Card,
  ConfirmButton,
  Empty,
  Field,
  FilterBar,
  filterSelectClass,
  nativeSelectClass,
  PageHeader,
  useAction,
} from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { formatDate } from "~/lib/format";
import { buildPartnerMaterialLink } from "~/lib/links";
import { LOGO_ACCEPT } from "~/lib/logo";
import {
  fillMaterialText,
  isMaterialUrlOnProgramSite,
  MATERIAL_BODY_MAX,
  MATERIAL_TITLE_MAX,
  MATERIAL_URL_MAX,
  materialTextNeedsLink,
  type MaterialKind,
} from "~/lib/materials";
import {
  createMaterialFn,
  deleteMaterialFn,
  getMaterialsFn,
  updateMaterialFn,
} from "~/server/fns/admin";

export const Route = createFileRoute("/admin/materials")({
  validateSearch: z.object({ program: z.string().max(64).optional() }),
  loaderDeps: ({ search }) => ({ program: search.program }),
  loader: ({ deps }) => getMaterialsFn({ data: deps }),
  component: MaterialsPage,
});

type Data = Awaited<ReturnType<typeof getMaterialsFn>>;
type Material = Data["materials"][number];
type ProgramOption = Data["programs"][number];

const EXAMPLE_CODE = "example";

/** The link an example partner would copy: the program's landing page with their code. */
function exampleLink(destinationUrl: string): string {
  try {
    const url = new URL(destinationUrl);
    url.searchParams.set("via", EXAMPLE_CODE);
    return url.toString();
  } catch {
    return destinationUrl;
  }
}

function kindLabel(
  labels: { text: string; link: string; image: string },
  kind: MaterialKind,
): string {
  return kind === "text" ? labels.text : kind === "link" ? labels.link : labels.image;
}

function MaterialForm(props: {
  material: Material | null;
  programs: ProgramOption[];
  initialProgramId: string;
  onDone: () => void;
}) {
  const t = useTranslations("materials");
  const tc = useTranslations("common");
  const router = useRouter();
  const { run, pending } = useAction();
  const { material } = props;
  const prefix = material ? `material-${material.id}` : "material-new";
  const [kind, setKind] = useState<MaterialKind>(material?.kind ?? "text");
  const [programId, setProgramId] = useState(material?.programId ?? props.initialProgramId);
  const [title, setTitle] = useState(material?.title ?? "");
  const [body, setBody] = useState(material?.body ?? "");
  const [url, setUrl] = useState(material?.url ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const busy = pending || uploading;

  const program =
    props.programs.find((row) => row.id === programId) ??
    props.programs.find((row) => row.id === material?.programId) ??
    props.programs[0];
  const textPreview = fillMaterialText(body, {
    link: program ? exampleLink(program.destinationUrl) : null,
    code: EXAMPLE_CODE,
  });
  // The preview stamps the example partner onto the page as typed, but only once the
  // page is actually on the program's site (the save check gives the reason).
  const linkPreview =
    url.trim() && program && isMaterialUrlOnProgramSite(url.trim(), program.destinationUrl)
      ? buildPartnerMaterialLink(url.trim(), EXAMPLE_CODE)
      : null;
  const canSave =
    title.trim().length > 0 &&
    (kind !== "text" || body.trim().length > 0) &&
    (kind !== "link" || url.trim().length > 0) &&
    (material !== null || kind !== "image" || file !== null) &&
    (material !== null || program !== undefined);

  /** Uploads an image material (create or replace); on failure the typed form stays put. */
  async function uploadImage(path: string, fields: Record<string, string>): Promise<boolean> {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    if (file) form.append("file", file);
    setUploading(true);
    try {
      const response = await fetch(path, { method: "POST", body: form });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message =
          typeof payload === "object" &&
          payload !== null &&
          "error" in payload &&
          typeof payload.error === "object" &&
          payload.error !== null &&
          "message" in payload.error &&
          typeof payload.error.message === "string"
            ? payload.error.message
            : tc("error");
        toast.error(message);
        return false;
      }
      toast.success(tc("saved"));
      await router.invalidate();
      return true;
    } finally {
      setUploading(false);
    }
  }

  return (
    <form
      className="grid grid-cols-1 gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSave || busy) return;
        if (kind === "image") {
          if (!material) {
            if (!program) return;
            void uploadImage("/api/materials", { programId: program.id, title: title.trim() }).then(
              (saved) => {
                if (saved) props.onDone();
              },
            );
          } else if (file) {
            void uploadImage(`/api/materials/${material.id}`, {
              title: title.trim(),
            }).then((saved) => {
              if (saved) props.onDone();
            });
          } else {
            void run(
              () =>
                updateMaterialFn({
                  data: { id: material.id, kind: "image", title: title.trim() },
                }),
              tc("saved"),
            ).then((saved) => {
              if (saved) props.onDone();
            });
          }
          return;
        }
        const action = material
          ? kind === "text"
            ? () =>
                updateMaterialFn({
                  data: { id: material.id, kind: "text", title: title.trim(), body: body.trim() },
                })
            : () =>
                updateMaterialFn({
                  data: { id: material.id, kind: "link", title: title.trim(), url: url.trim() },
                })
          : kind === "text"
            ? () =>
                createMaterialFn({
                  data: {
                    programId: program?.id ?? "",
                    kind: "text",
                    title: title.trim(),
                    body: body.trim(),
                  },
                })
            : () =>
                createMaterialFn({
                  data: {
                    programId: program?.id ?? "",
                    kind: "link",
                    title: title.trim(),
                    url: url.trim(),
                  },
                });
        void run(action, tc("saved")).then((saved) => {
          if (saved) props.onDone();
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {material ? (
          <Field label={t("kind")}>
            <p className="text-sm">
              {kindLabel(
                { text: t("kindText"), link: t("kindLink"), image: t("kindImage") },
                material.kind,
              )}
            </p>
          </Field>
        ) : (
          <Field label={t("kind")} htmlFor={`${prefix}-kind`} required>
            <select
              id={`${prefix}-kind`}
              className={nativeSelectClass}
              value={kind}
              onChange={(e) =>
                setKind(
                  e.target.value === "link"
                    ? "link"
                    : e.target.value === "image"
                      ? "image"
                      : "text",
                )
              }
            >
              <option value="text">{t("kindText")}</option>
              <option value="link">{t("kindLink")}</option>
              <option value="image">{t("kindImage")}</option>
            </select>
          </Field>
        )}
        {!material && props.programs.length > 1 ? (
          <Field label={tc("program")} htmlFor={`${prefix}-program`} required>
            <select
              id={`${prefix}-program`}
              className={nativeSelectClass}
              value={program?.id ?? ""}
              onChange={(e) => setProgramId(e.target.value)}
            >
              {props.programs.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
      </div>
      <div>
        <Field label={t("materialTitle")} htmlFor={`${prefix}-title`} required>
          <Input
            id={`${prefix}-title`}
            required
            maxLength={MATERIAL_TITLE_MAX}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
      </div>
      {kind === "text" ? (
        <div className="grid grid-cols-1 content-start gap-3">
          <Field label={t("body")} hint={t("bodyHint")} htmlFor={`${prefix}-body`} required>
            <Textarea
              id={`${prefix}-body`}
              required
              rows={4}
              maxLength={MATERIAL_BODY_MAX}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </Field>
          {body.trim() && !materialTextNeedsLink(body) ? (
            <p className="text-xs text-muted-foreground">{t("noLinkHint")}</p>
          ) : null}
          {body.trim() ? (
            <div>
              <div className="mb-1 text-xs text-muted-foreground">{t("preview")}</div>
              <p className="rounded-lg border bg-muted p-3 text-sm break-words whitespace-pre-wrap">
                {textPreview}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
      {kind === "link" ? (
        <div className="grid grid-cols-1 content-start gap-3">
          <Field label={t("url")} hint={t("urlHint")} htmlFor={`${prefix}-url`} required>
            <Input
              id={`${prefix}-url`}
              required
              type="url"
              maxLength={MATERIAL_URL_MAX}
              placeholder="https://example.com/pricing"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </Field>
          {linkPreview ? (
            <div>
              <div className="mb-1 text-xs text-muted-foreground">{t("preview")}</div>
              <p className="rounded-lg border bg-muted p-3 font-mono text-xs break-all">
                {linkPreview}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
      {kind === "image" ? (
        <div className="grid grid-cols-1 content-start gap-2">
          <Field
            label={t("imageFile")}
            hint={t("imageHint")}
            htmlFor={`${prefix}-file`}
            required={!material}
          >
            <Input
              id={`${prefix}-file`}
              type="file"
              accept={LOGO_ACCEPT}
              required={!material}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </Field>
          {material ? <p className="text-xs text-muted-foreground">{t("imageKeepHint")}</p> : null}
          {file ? <p className="text-xs break-all text-muted-foreground">{file.name}</p> : null}
        </div>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={props.onDone}>
          {tc("cancel")}
        </Button>
        <Button type="submit" loading={busy} disabled={!canSave}>
          {tc("save")}
        </Button>
      </div>
    </form>
  );
}

function MaterialCard(props: {
  material: Material;
  programs: ProgramOption[];
  showProgram: boolean;
}) {
  const t = useTranslations("materials");
  const tc = useTranslations("common");
  const locale = useLocale();
  const { run, pending } = useAction();
  const [editing, setEditing] = useState(false);
  const { material } = props;
  return (
    <Card
      title={material.title}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setEditing((value) => !value)}>
            {t("edit")}
          </Button>
          <ConfirmButton
            label={t("delete")}
            title={t("deleteTitle", { name: material.title })}
            description={t("deleteHint")}
            confirmLabel={t("deleteConfirm")}
            variant="danger"
            size="sm"
            loading={pending}
            onConfirm={() =>
              void run(() => deleteMaterialFn({ data: { id: material.id } }), tc("saved"))
            }
          />
        </div>
      }
    >
      <div className="mb-3 flex flex-wrap gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span>
          {kindLabel(
            { text: t("kindText"), link: t("kindLink"), image: t("kindImage") },
            material.kind,
          )}
        </span>
        {props.showProgram ? <span>· {material.programName}</span> : null}
        <span>· {formatDate(material.createdAt, locale)}</span>
      </div>
      {material.kind === "text" && material.body ? (
        <p className="rounded-lg border bg-muted/40 p-3 text-sm break-words whitespace-pre-wrap">
          {material.body}
        </p>
      ) : null}
      {material.kind === "link" && material.url ? (
        <>
          <code className="block rounded-lg border bg-muted px-3 py-2 font-mono text-xs break-all">
            {material.url}
          </code>
          {material.linkStale ? (
            <p className="mt-2 text-sm text-destructive">{t("linkStale")}</p>
          ) : null}
        </>
      ) : null}
      {material.kind === "image" ? (
        <div className="aspect-[4/3] w-full max-w-md overflow-hidden rounded-lg border bg-muted">
          <img
            src={`/api/materials/${material.id}`}
            alt={material.title}
            loading="lazy"
            className="size-full object-contain"
          />
        </div>
      ) : null}
      {editing ? (
        <div className="mt-4 border-t pt-4">
          <MaterialForm
            key={`${material.id}-${material.updatedAt.toISOString()}`}
            material={material}
            programs={props.programs}
            initialProgramId={material.programId}
            onDone={() => setEditing(false)}
          />
        </div>
      ) : null}
    </Card>
  );
}

function MaterialsPage() {
  const t = useTranslations("materials");
  const tc = useTranslations("common");
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const [adding, setAdding] = useState(false);
  const { programs, materials } = data;
  const initialProgramId =
    programs.find((row) => row.id === search.program)?.id ?? programs[0]?.id ?? "";

  return (
    <>
      <PageHeader
        title={t("title")}
        actions={
          <Button
            variant={adding ? "outline" : "default"}
            disabled={programs.length === 0}
            onClick={() => setAdding((value) => !value)}
          >
            {t("add")}
          </Button>
        }
      />
      <AdminProgramTabs />
      {adding ? (
        <Card className="mb-4">
          <MaterialForm
            key={`new-${initialProgramId}`}
            material={null}
            programs={programs}
            initialProgramId={initialProgramId}
            onDone={() => setAdding(false)}
          />
        </Card>
      ) : null}
      {programs.length > 1 ? (
        <FilterBar>
          <label className="sr-only" htmlFor="materials-program-filter">
            {tc("program")}
          </label>
          <select
            id="materials-program-filter"
            className={filterSelectClass}
            value={search.program ?? ""}
            onChange={(e) => {
              const program = e.target.value || undefined;
              void navigate({ search: () => ({ program }), replace: true });
            }}
          >
            <option value="">{t("allPrograms")}</option>
            {programs.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </FilterBar>
      ) : null}
      {programs.length === 0 ? (
        <Card>
          <Empty>{t("emptyNoProgram")}</Empty>
        </Card>
      ) : materials.length === 0 ? (
        <Card>
          <Empty>{t("empty")}</Empty>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {materials.map((material) => (
            <MaterialCard
              key={material.id}
              material={material}
              programs={programs}
              showProgram={programs.length > 1}
            />
          ))}
        </div>
      )}
    </>
  );
}
