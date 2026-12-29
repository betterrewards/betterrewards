import {
  computeLogoDimensions,
  hasTransparentPixels,
  LOGO_MAX_DIMENSION,
  type LogoAllowedMime,
} from "~/lib/logo";

const PNG_PREFERRED_MAX_BYTES = 150 * 1024;
const JPEG_QUALITY = 0.86;
const WEBP_QUALITY = 0.88;

const EXTENSION_BY_MIME: Record<LogoAllowedMime, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: LogoAllowedMime,
  quality?: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

function loadImage(file: File): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.addEventListener(
      "load",
      () => {
        resolve({
          source: img,
          width: img.naturalWidth,
          height: img.naturalHeight,
          release: () => URL.revokeObjectURL(url),
        });
      },
      { once: true },
    );
    img.addEventListener(
      "error",
      () => {
        URL.revokeObjectURL(url);
        reject(new Error("Could not decode image"));
      },
      { once: true },
    );
    img.src = url;
  });
}

function renamedFile(originalName: string, blob: Blob, mimeType: LogoAllowedMime): File {
  const stem = originalName.replace(/\.[^.]+$/, "") || "image";
  return new File([blob], `${stem}.${EXTENSION_BY_MIME[mimeType]}`, {
    type: mimeType,
    lastModified: Date.now(),
  });
}

/**
 * Downscales a picture (by default a logo, 512px) to `maxDimension` on the longest edge and picks
 * the smallest crisp encoding (preserving transparency and preferring email-safe PNG/JPEG when
 * compact). Falls back to the original file if canvas encoding is unavailable.
 */
export async function compressImageFile(
  file: File,
  maxDimension = LOGO_MAX_DIMENSION,
): Promise<File> {
  if (typeof document === "undefined") return file;

  let loaded: Awaited<ReturnType<typeof loadImage>>;
  try {
    loaded = await loadImage(file);
  } catch {
    return file;
  }

  try {
    const { width, height, resized } = computeLogoDimensions(
      loaded.width,
      loaded.height,
      maxDimension,
    );
    if (width <= 0 || height <= 0) return file;

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return file;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(loaded.source, 0, 0, width, height);

    const alpha = hasTransparentPixels(ctx.getImageData(0, 0, width, height).data);

    let best: { blob: Blob; mimeType: LogoAllowedMime } | null = null;

    const pngBlob = await canvasToBlob(canvas, "image/png");
    if (pngBlob && pngBlob.type === "image/png") {
      best = { blob: pngBlob, mimeType: "image/png" };
    }

    if (alpha) {
      // Keep PNG when compact for universal email/OG support; fall back to WebP only if heavy.
      if (!best || best.blob.size > PNG_PREFERRED_MAX_BYTES) {
        const webpBlob = await canvasToBlob(canvas, "image/webp", WEBP_QUALITY);
        if (
          webpBlob &&
          webpBlob.type === "image/webp" &&
          (!best || webpBlob.size < best.blob.size)
        ) {
          best = { blob: webpBlob, mimeType: "image/webp" };
        }
      }
    } else {
      // Opaque logo: pick whichever of lossless PNG or crisp JPEG is smaller.
      const jpegBlob = await canvasToBlob(canvas, "image/jpeg", JPEG_QUALITY);
      if (jpegBlob && jpegBlob.type === "image/jpeg" && (!best || jpegBlob.size < best.blob.size)) {
        best = { blob: jpegBlob, mimeType: "image/jpeg" };
      }
    }

    if (!best) return file;
    // If we didn't need to resize and re-encoding wasn't smaller, keep the original untouched.
    if (!resized && best.blob.size >= file.size) return file;
    return renamedFile(file.name, best.blob, best.mimeType);
  } finally {
    loaded.release();
  }
}
