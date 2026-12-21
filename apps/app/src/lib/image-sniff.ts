// Client-safe sniffing of raster image types from magic bytes, shared by every upload
// (brand logo, partner proofs, program materials) so a spoofed Content-Type cannot
// smuggle HTML, SVG or scripts in as an image.

export const RASTER_IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;

export type RasterImageMime = (typeof RASTER_IMAGE_MIMES)[number];

/** Sniffs magic bytes so spoofed Content-Type headers cannot smuggle HTML/SVG/scripts as images. */
export function detectRasterImageMime(bytes: Uint8Array): RasterImageMime | null {
  if (bytes.byteLength < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/** `image/jpg` is what some browsers and tools send for a JPEG; treat it as JPEG. */
export function normalizeDeclaredImageMime(raw: string): string {
  const lowered = raw.trim().toLowerCase();
  if (lowered === "image/jpg") return "image/jpeg";
  return lowered;
}
