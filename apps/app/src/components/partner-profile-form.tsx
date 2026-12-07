import { useRouter } from "@tanstack/react-router";
import { ExternalLink, FileText, Plus, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import { Field, nativeSelectClass, useAction } from "~/components/kit";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import {
  AUDIENCE_SIZES,
  CHANNEL_KINDS,
  detectChannelKind,
  PROOF_MAX_BYTES,
  PROOF_MAX_FILES,
  type AudienceSize,
  type ChannelKind,
  type PartnerChannel,
  type PartnerProofFileMeta,
  type PartnerProofLink,
} from "~/lib/onboarding";
import { savePartnerProfileFn } from "~/server/fns/onboarding";
import type { PartnerProfileView } from "~/server/services/onboarding";

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const pickChannelKind = (value: string): ChannelKind =>
  CHANNEL_KINDS.find((kind) => kind === value) ?? "other";

const pickAudienceSize = (value: string): AudienceSize | "" =>
  AUDIENCE_SIZES.find((size) => size === value) ?? "";

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

let channelRowSeq = 1;
const nextRowId = () => channelRowSeq++;

export function PartnerProfileForm(props: {
  defaultName: string;
  /** Prefills an empty bio (the note from the join page's application). */
  defaultBio?: string | null;
  initialProfile: PartnerProfileView | null;
  submitLabel: string;
  /** Bio and at least one channel (the owner reviews applications by hand). Default true. */
  requireDetails?: boolean;
  /** At least one proof file or link. Default true; only meaningful with requireDetails. */
  requireProof?: boolean;
  onSaved?: () => void;
}) {
  const t = useTranslations("partnerProfile");
  const tc = useTranslations("common");
  const router = useRouter();
  const { run, pending } = useAction();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [displayName, setDisplayName] = useState(props.defaultName);
  const [bio, setBio] = useState(props.initialProfile?.bio || props.defaultBio || "");
  const [websiteUrl, setWebsiteUrl] = useState(props.initialProfile?.websiteUrl ?? "");
  const [audienceSize, setAudienceSize] = useState<AudienceSize | "">(
    props.initialProfile?.audienceSize ?? "",
  );
  const [channels, setChannels] = useState<(PartnerChannel & { rowId: number })[]>(() =>
    (props.initialProfile?.channels.length
      ? props.initialProfile.channels
      : [{ kind: "other" as const, url: "", followers: "" }]
    ).map((channel) => ({ ...channel, rowId: nextRowId() })),
  );
  // Rows whose platform the partner picked by hand; the others follow the URL.
  const [kindPicked, setKindPicked] = useState<boolean[]>(() =>
    (props.initialProfile?.channels ?? []).map(() => true),
  );
  const [proofLinks, setProofLinks] = useState<PartnerProofLink[]>(
    props.initialProfile?.proofLinks ?? [],
  );
  const [proofFiles, setProofFiles] = useState<PartnerProofFileMeta[]>(
    props.initialProfile?.proofFiles ?? [],
  );
  const [uploading, setUploading] = useState(false);
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const proofSectionRef = useRef<HTMLDivElement | null>(null);
  const channelsSectionRef = useRef<HTMLDivElement | null>(null);

  const validChannels = channels
    .map((channel) => ({
      kind: channel.kind,
      url: channel.url.trim(),
      followers: channel.followers?.trim() || null,
    }))
    .filter((channel) => channel.url.length > 0);
  const validProofLinks = proofLinks
    .map((link) => ({ label: link.label.trim(), url: link.url.trim() }))
    .filter((link) => link.label.length > 0 && link.url.length > 0);

  const hasProof = proofFiles.length > 0 || validProofLinks.length > 0;
  const requireDetails = props.requireDetails ?? true;
  const requireProof = requireDetails && (props.requireProof ?? true);

  const displayNameError = attemptedSubmit && !displayName.trim() ? t("displayNameRequired") : null;
  const websiteError =
    attemptedSubmit && websiteUrl.trim() && !isValidHttpUrl(websiteUrl.trim())
      ? t("urlInvalid")
      : null;
  const bioError =
    attemptedSubmit && requireDetails && bio.trim().length < 10 ? t("bioRequired") : null;
  const hasInvalidChannelUrl = validChannels.some((channel) => !isValidHttpUrl(channel.url));
  const channelError = attemptedSubmit
    ? hasInvalidChannelUrl
      ? t("urlInvalid")
      : requireDetails && validChannels.length === 0
        ? t("channelRequired")
        : null
    : null;
  const hasInvalidProofUrl = proofLinks.some(
    (link) => link.url.trim().length > 0 && !isValidHttpUrl(link.url.trim()),
  );
  const proofError = attemptedSubmit
    ? hasInvalidProofUrl
      ? t("urlInvalid")
      : requireProof && !hasProof
        ? t("proofRequired")
        : null
    : null;

  async function handleFileSelect(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    setUploading(true);
    try {
      for (const file of files) {
        if (file.size > PROOF_MAX_BYTES) {
          toast.error(t("fileTooLarge"));
          continue;
        }
        const body = new FormData();
        body.set("file", file);
        const response = await fetch("/api/portal/proofs", { method: "POST", body });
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
          continue;
        }
        if (
          typeof payload === "object" &&
          payload !== null &&
          "file" in payload &&
          typeof payload.file === "object" &&
          payload.file !== null &&
          "id" in payload.file &&
          typeof payload.file.id === "string" &&
          "fileName" in payload.file &&
          typeof payload.file.fileName === "string" &&
          "mimeType" in payload.file &&
          typeof payload.file.mimeType === "string" &&
          "sizeBytes" in payload.file &&
          typeof payload.file.sizeBytes === "number"
        ) {
          const added: PartnerProofFileMeta = {
            id: payload.file.id,
            fileName: payload.file.fileName,
            mimeType: payload.file.mimeType,
            sizeBytes: payload.file.sizeBytes,
            createdAt: new Date().toISOString(),
          };
          setProofFiles((prev) => [added, ...prev]);
          toast.success(t("fileUploaded"));
        }
      }
      await router.invalidate();
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleDeleteFile(id: string) {
    const response = await fetch(`/api/partner-proofs/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (!response.ok) {
      toast.error(tc("error"));
      return;
    }
    setProofFiles((prev) => prev.filter((file) => file.id !== id));
    await router.invalidate();
  }

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        setAttemptedSubmit(true);
        if (!displayName.trim()) {
          document.getElementById("profile-display-name")?.focus();
          return;
        }
        if (websiteUrl.trim() && !isValidHttpUrl(websiteUrl.trim())) {
          document.getElementById("profile-website")?.focus();
          return;
        }
        if (requireDetails && bio.trim().length < 10) {
          document.getElementById("profile-bio")?.focus();
          return;
        }
        if (hasInvalidChannelUrl || (requireDetails && validChannels.length === 0)) {
          channelsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
        if (hasInvalidProofUrl || (requireProof && !hasProof)) {
          proofSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
        void run(
          () =>
            savePartnerProfileFn({
              data: {
                displayName: displayName.trim(),
                bio,
                websiteUrl: websiteUrl.trim() || null,
                audienceSize: audienceSize || null,
                channels: validChannels,
                proofLinks: validProofLinks,
              },
            }),
          tc("saved"),
        ).then((result) => {
          if (result?.ok) props.onSaved?.();
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={t("displayName")}
          htmlFor="profile-display-name"
          required
          error={displayNameError}
        >
          <Input
            id="profile-display-name"
            required
            aria-invalid={Boolean(displayNameError)}
            maxLength={120}
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </Field>
        <Field label={t("audienceSize")} htmlFor="profile-audience">
          <select
            id="profile-audience"
            className={nativeSelectClass}
            value={audienceSize}
            onChange={(event) => setAudienceSize(pickAudienceSize(event.target.value))}
          >
            <option value="">{t("audiencePlaceholder")}</option>
            {AUDIENCE_SIZES.map((size) => (
              <option key={size} value={size}>
                {t(`audiences.${size}`)}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <Field
        label={t("websiteUrl")}
        hint={t("websiteHint")}
        error={websiteError}
        htmlFor="profile-website"
      >
        <Input
          id="profile-website"
          type="url"
          aria-invalid={Boolean(websiteError)}
          placeholder="https://yoursite.com"
          value={websiteUrl}
          onChange={(event) => setWebsiteUrl(event.target.value)}
        />
      </Field>

      <Field
        label={t("bio")}
        hint={t("bioHint")}
        required={requireDetails}
        error={bioError}
        htmlFor="profile-bio"
      >
        <Textarea
          id="profile-bio"
          required={requireDetails}
          aria-invalid={Boolean(bioError)}
          minLength={requireDetails ? 10 : undefined}
          maxLength={1500}
          rows={3}
          placeholder={t("bioPlaceholder")}
          value={bio}
          onChange={(event) => setBio(event.target.value)}
        />
      </Field>

      <div
        ref={channelsSectionRef}
        className={`grid gap-2.5 rounded-xl border bg-muted/25 p-4 ${channelError ? "border-destructive/60" : ""}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">
              {requireDetails ? t("channelsTitle") : t("channelsTitleOptional")}
            </h3>
            <p className="text-xs text-muted-foreground">{t("channelsHint")}</p>
          </div>
          {channels.length < 10 ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setChannels((prev) => [
                  ...prev,
                  { kind: "other", url: "", followers: "", rowId: nextRowId() },
                ]);
                setKindPicked((prev) => [...prev.slice(0, channels.length), false]);
              }}
            >
              <Plus className="size-3.5" aria-hidden />
              {t("addChannel")}
            </Button>
          ) : null}
        </div>
        <div className="grid gap-2.5">
          {channels.map((channel, index) => (
            <div
              key={channel.rowId}
              className="grid gap-2 rounded-lg border bg-card p-3 sm:grid-cols-[140px_1fr_130px_auto]"
            >
              <select
                aria-label={t("channelType")}
                className={nativeSelectClass}
                value={channel.kind}
                onChange={(event) => {
                  setKindPicked((prev) => {
                    const next = [...prev];
                    next[index] = true;
                    return next;
                  });
                  setChannels((prev) =>
                    prev.map((item, i) =>
                      i === index ? { ...item, kind: pickChannelKind(event.target.value) } : item,
                    ),
                  );
                }}
              >
                {CHANNEL_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {t(`channelKinds.${kind}`)}
                  </option>
                ))}
              </select>
              <Input
                type="url"
                required={requireDetails && index === 0}
                placeholder="https://…"
                aria-label={t("channelUrl")}
                value={channel.url}
                onChange={(event) => {
                  const url = event.target.value;
                  const detected = kindPicked[index] ? null : detectChannelKind(url);
                  setChannels((prev) =>
                    prev.map((item, i) =>
                      i === index
                        ? { ...item, url, ...(detected ? { kind: detected } : {}) }
                        : item,
                    ),
                  );
                }}
              />
              <Input
                maxLength={60}
                placeholder={t("followersPlaceholder")}
                aria-label={t("followers")}
                value={channel.followers ?? ""}
                onChange={(event) =>
                  setChannels((prev) =>
                    prev.map((item, i) =>
                      i === index ? { ...item, followers: event.target.value } : item,
                    ),
                  )
                }
              />
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={channels.length === 1}
                aria-label={t("remove")}
                onClick={() => {
                  setChannels((prev) => prev.filter((_, i) => i !== index));
                  setKindPicked((prev) => prev.filter((_, i) => i !== index));
                }}
              >
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
          ))}
        </div>
        {channelError ? (
          <p role="alert" className="text-xs font-medium text-destructive">
            {channelError}
          </p>
        ) : null}
      </div>

      <div
        ref={proofSectionRef}
        className={`grid gap-3 rounded-xl border bg-muted/25 p-4 ${proofError ? "border-destructive/60" : ""}`}
      >
        <div>
          <h3 className="text-sm font-semibold">
            {requireProof ? t("proofsTitle") : t("proofsTitleOptional")}
          </h3>
          <p className="text-xs text-muted-foreground">
            {requireProof ? t("proofsHint") : t("proofsHintOptional")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,application/pdf,image/png,image/jpeg,image/webp"
            multiple
            className="hidden"
            onChange={(event) => void handleFileSelect(event.target.files)}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={uploading || proofFiles.length >= PROOF_MAX_FILES}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload className="size-3.5" aria-hidden />
            {uploading ? tc("loading") : t("uploadProof")}
          </Button>
          <span className="text-xs text-muted-foreground">
            {t("uploadLimit", { count: proofFiles.length, max: PROOF_MAX_FILES })}
          </span>
        </div>

        {proofFiles.length > 0 ? (
          <ul className="m-0 grid list-none gap-2 p-0">
            {proofFiles.map((file) => (
              <li
                key={file.id}
                className="flex items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2 text-sm"
              >
                <a
                  href={`/api/partner-proofs/${file.id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="flex min-w-0 items-center gap-2 hover:underline"
                >
                  <FileText className="size-4 flex-none text-muted-foreground" aria-hidden />
                  <span className="truncate font-medium">{file.fileName}</span>
                  <span className="flex-none text-xs text-muted-foreground">
                    ({formatFileSize(file.sizeBytes)})
                  </span>
                  <ExternalLink className="size-3 flex-none text-muted-foreground" aria-hidden />
                </a>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={t("remove")}
                  onClick={() => void handleDeleteFile(file.id)}
                >
                  <Trash2 className="size-3.5" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}

        <div className="border-t pt-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {t("proofLinksTitle")}
            </span>
            {proofLinks.length < 10 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setProofLinks((prev) => [...prev, { label: "", url: "" }])}
              >
                <Plus className="size-3.5" aria-hidden />
                {t("addProofLink")}
              </Button>
            ) : null}
          </div>
          {proofLinks.length > 0 ? (
            <div className="grid gap-2">
              {proofLinks.map((link, index) => (
                <div
                  key={`proof-link-${index}`}
                  className="grid gap-2 rounded-lg border bg-card p-2.5 sm:grid-cols-[180px_1fr_auto]"
                >
                  <Input
                    maxLength={80}
                    placeholder={t("proofLinkLabelPlaceholder")}
                    value={link.label}
                    onChange={(event) =>
                      setProofLinks((prev) =>
                        prev.map((item, i) =>
                          i === index ? { ...item, label: event.target.value } : item,
                        ),
                      )
                    }
                  />
                  <Input
                    type="url"
                    placeholder="https://notion.so/your-media-kit"
                    value={link.url}
                    onChange={(event) =>
                      setProofLinks((prev) =>
                        prev.map((item, i) =>
                          i === index ? { ...item, url: event.target.value } : item,
                        ),
                      )
                    }
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={t("remove")}
                    onClick={() => setProofLinks((prev) => prev.filter((_, i) => i !== index))}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
              ))}
            </div>
          ) : null}
        </div>

        {proofError ? (
          <p role="alert" className="text-xs font-medium text-destructive">
            {proofError}
          </p>
        ) : requireProof && !hasProof ? (
          <p className="text-xs text-muted-foreground">{t("proofRequired")}</p>
        ) : null}
      </div>

      <div className="flex justify-end">
        <Button type="submit" disabled={pending || uploading}>
          {props.submitLabel}
        </Button>
      </div>
    </form>
  );
}
