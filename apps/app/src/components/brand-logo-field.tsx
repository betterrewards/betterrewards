import { useRouter } from "@tanstack/react-router";
import { ImageIcon, Link2, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import { BrandLogo } from "~/components/brand";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  isDisplayableLogoUrl,
  isManagedLogoUrl,
  LOGO_ACCEPT,
  LOGO_ALLOWED_MIMES,
  LOGO_CLIENT_MAX_RAW_BYTES,
  LOGO_MAX_BYTES,
} from "~/lib/logo";
import { compressImageFile } from "~/lib/image-compress";

export function BrandLogoField({
  id,
  value,
  onChange,
  fallbackName,
  disabled = false,
  httpsTitle,
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
  fallbackName?: string;
  disabled?: boolean;
  httpsTitle?: string;
}) {
  const t = useTranslations("settings");
  const tc = useTranslations("common");
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [showUrlInput, setShowUrlInput] = useState(
    () => Boolean(value.trim()) && !isManagedLogoUrl(value),
  );

  const hasLogo = isDisplayableLogoUrl(value);
  const busy = uploading || removing;

  async function uploadFile(file: File) {
    if (disabled || busy) return;
    if (file.size > LOGO_CLIENT_MAX_RAW_BYTES) {
      toast.error(t("logoTooLarge"));
      return;
    }
    const normalizedType = file.type === "image/jpg" ? "image/jpeg" : file.type;
    if (normalizedType && !LOGO_ALLOWED_MIMES.some((mime) => mime === normalizedType)) {
      toast.error(t("logoUnsupported"));
      return;
    }
    setUploading(true);
    try {
      const optimized = await compressImageFile(file);
      if (optimized.size > LOGO_MAX_BYTES) {
        toast.error(t("logoTooLarge"));
        return;
      }
      const form = new FormData();
      form.append("file", optimized);
      const response = await fetch("/api/admin/logo", {
        method: "POST",
        body: form,
      });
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
        return;
      }
      if (
        typeof payload === "object" &&
        payload !== null &&
        "logoUrl" in payload &&
        typeof payload.logoUrl === "string"
      ) {
        onChange(payload.logoUrl);
        setShowUrlInput(false);
        toast.success(t("logoUploaded"));
        await router.invalidate();
      }
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function handleRemove() {
    if (disabled || busy) return;
    if (isManagedLogoUrl(value)) {
      setRemoving(true);
      try {
        const response = await fetch("/api/admin/logo", { method: "DELETE" });
        if (!response.ok) {
          toast.error(tc("error"));
          return;
        }
        onChange("");
        toast.success(t("logoRemoved"));
        await router.invalidate();
      } finally {
        setRemoving(false);
      }
      return;
    }
    onChange("");
  }

  return (
    <div className="grid gap-2.5">
      <div
        className={`flex flex-wrap items-center gap-4 rounded-xl border border-dashed p-3.5 transition-colors ${
          dragging
            ? "border-primary bg-primary/[0.06]"
            : "border-border bg-muted/25 hover:border-primary/40"
        } ${disabled ? "opacity-60" : ""}`}
        onDragOver={(event) => {
          if (disabled) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          if (disabled) return;
          const file = event.dataTransfer.files[0];
          if (file) void uploadFile(file);
        }}
      >
        <div className="flex size-14 flex-none items-center justify-center overflow-hidden rounded-xl border bg-background">
          {hasLogo ? (
            <BrandLogo
              src={value.trim()}
              fallbackName={fallbackName}
              className="size-12 rounded-lg object-contain"
            />
          ) : (
            <ImageIcon className="size-5 text-muted-foreground" aria-hidden />
          )}
        </div>
        <div className="grid min-w-0 flex-1 gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={inputRef}
              id={`${id}-file`}
              type="file"
              accept={LOGO_ACCEPT}
              disabled={disabled || busy}
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void uploadFile(file);
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={uploading}
              disabled={disabled || removing}
              onClick={() => inputRef.current?.click()}
            >
              <Upload className="size-3.5" aria-hidden />
              {hasLogo ? t("logoReplace") : t("logoUpload")}
            </Button>
            {value.trim() ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                loading={removing}
                disabled={disabled || uploading}
                onClick={() => void handleRemove()}
              >
                <Trash2 className="size-3.5" aria-hidden />
                {t("logoRemove")}
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">{t("logoDropHint")}</p>
        </div>
      </div>

      {!disabled ? (
        <div className="grid gap-2">
          <button
            type="button"
            className="inline-flex w-fit items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
            onClick={() => setShowUrlInput((open) => !open)}
          >
            <Link2 className="size-3.5" aria-hidden />
            {showUrlInput ? t("logoHideUrl") : t("logoUseUrl")}
          </button>
          {showUrlInput ? (
            <Input
              id={id}
              type="url"
              maxLength={2048}
              pattern={isManagedLogoUrl(value) ? undefined : "https://.+"}
              title={httpsTitle}
              placeholder="https://acme.com/logo.png"
              value={value}
              onChange={(event) => onChange(event.target.value)}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
