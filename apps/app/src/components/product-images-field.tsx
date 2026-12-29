import { useRouter } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, ImagePlus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "use-intl";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { compressImageFile } from "~/lib/image-compress";
import { LOGO_ACCEPT, LOGO_CLIENT_MAX_RAW_BYTES } from "~/lib/logo";
import {
  PRODUCT_IMAGE_CAPTION_MAX,
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_MAX_DIMENSION,
  PRODUCT_IMAGES_MAX,
  type ProductImage,
} from "~/lib/product-page";
import { arrangeProductImagesFn, removeProductImageFn } from "~/server/fns/product-page";

/** The server's own words for why an upload was refused. */
async function refusal(response: Response): Promise<string | null> {
  const payload: unknown = await response.json().catch(() => null);
  const error =
    typeof payload === "object" && payload !== null && "error" in payload ? payload.error : null;
  return typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
    ? error.message
    : null;
}

/**
 * The pictures of the product page. Every change is saved at once: an upload, a new order, a
 * removal, and a caption when its field is left.
 */
export function ProductImagesField({
  images: saved,
  run,
  pending,
  disabled = false,
}: {
  images: ProductImage[];
  run: <T>(action: () => Promise<T>, success?: string) => Promise<T | undefined>;
  pending: boolean;
  disabled?: boolean;
}) {
  const t = useTranslations("productPage");
  const tc = useTranslations("common");
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  // What was typed or moved here and may not have come back from the server yet: a change right
  // after another builds on it, not on the older list.
  const captions = useRef(new Map<string, string>());
  const [order, setOrder] = useState<string[]>([]);
  const place = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  const images = saved.toSorted((a, b) => place(a.id) - place(b.id));
  const captionOf = (image: ProductImage) =>
    (captions.current.get(image.id) ?? image.caption ?? "").trim() || null;
  const busy = pending || uploading > 0;
  const room = PRODUCT_IMAGES_MAX - images.length;

  async function upload(files: File[]) {
    if (disabled || busy || files.length === 0) return;
    if (files.length > room) toast.error(t("tooMany", { max: PRODUCT_IMAGES_MAX }));
    const accepted = files.slice(0, room);
    setUploading(accepted.length);
    try {
      // One after the other: they keep the order they were picked in.
      for (const file of accepted) {
        const small =
          file.size > LOGO_CLIENT_MAX_RAW_BYTES
            ? file
            : await compressImageFile(file, PRODUCT_IMAGE_MAX_DIMENSION);
        if (small.size > PRODUCT_IMAGE_MAX_BYTES) {
          toast.error(t("tooLarge", { name: file.name }));
          continue;
        }
        const form = new FormData();
        form.append("file", small);
        const response = await fetch("/api/admin/product-images", { method: "POST", body: form });
        if (!response.ok) toast.error((await refusal(response)) ?? tc("error"));
      }
      await router.invalidate();
    } catch {
      toast.error(tc("error"));
    } finally {
      setUploading(0);
      if (input.current) input.current.value = "";
    }
  }

  const arrange = async (next: ProductImage[]) => {
    setOrder(next.map((image) => image.id));
    const done = await run(async () => {
      await arrangeProductImagesFn({
        data: { images: next.map((image) => ({ id: image.id, caption: captionOf(image) })) },
      });
      return true;
    });
    if (!done) setOrder([]);
  };
  const move = (index: number, by: -1 | 1) => {
    const next = [...images];
    const [moved] = next.splice(index, 1);
    if (moved) next.splice(index + by, 0, moved);
    void arrange(next);
  };

  return (
    <ul className="m-0 grid list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2 xl:grid-cols-3">
      {images.map((image, index) => (
        <li key={image.id} className="grid min-w-0 content-start gap-2">
          <div className="relative overflow-hidden rounded-lg border bg-muted">
            <img
              src={image.url}
              alt={image.caption ?? t("imageNumber", { number: index + 1 })}
              className="aspect-[5/3] w-full object-contain"
            />
            {index === 0 ? (
              <span className="absolute top-2 left-2 rounded-sm bg-foreground px-2 py-0.5 text-xs font-medium text-background">
                {t("cover")}
              </span>
            ) : null}
          </div>
          <Input
            aria-label={t("captionOf", { number: index + 1 })}
            placeholder={t("captionPlaceholder")}
            maxLength={PRODUCT_IMAGE_CAPTION_MAX}
            disabled={disabled}
            defaultValue={image.caption ?? ""}
            onChange={(event) => captions.current.set(image.id, event.target.value)}
            onBlur={() => {
              if (captionOf(image) !== image.caption) void arrange(images);
            }}
          />
          {disabled ? null : (
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t("moveEarlier", { number: index + 1 })}
                title={t("moveEarlier", { number: index + 1 })}
                disabled={busy || index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowLeft className="size-4" aria-hidden />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t("moveLater", { number: index + 1 })}
                title={t("moveLater", { number: index + 1 })}
                disabled={busy || index === images.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowRight className="size-4" aria-hidden />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="ml-auto"
                aria-label={t("removeImage", { number: index + 1 })}
                title={t("removeImage", { number: index + 1 })}
                disabled={busy}
                onClick={() => void run(() => removeProductImageFn({ data: { id: image.id } }))}
              >
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
          )}
        </li>
      ))}
      {disabled || room <= 0 ? null : (
        <li className="min-w-0">
          <input
            ref={input}
            type="file"
            multiple
            accept={LOGO_ACCEPT}
            aria-label={t("addImages")}
            disabled={busy}
            className="sr-only"
            tabIndex={-1}
            onChange={(event) => void upload([...(event.target.files ?? [])])}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => input.current?.click()}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              void upload([...event.dataTransfer.files]);
            }}
            className={`flex aspect-[5/3] w-full cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed p-4 text-center transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-progress disabled:opacity-60 ${
              dragging ? "border-foreground bg-muted" : "bg-muted/25 hover:border-foreground/40"
            }`}
          >
            <ImagePlus className="size-5 text-muted-foreground" aria-hidden />
            <span className="text-sm font-medium">
              {uploading > 0 ? t("uploading") : t("addImages")}
            </span>
            <span className="text-xs text-muted-foreground">{t("addImagesHint")}</span>
          </button>
        </li>
      )}
    </ul>
  );
}
