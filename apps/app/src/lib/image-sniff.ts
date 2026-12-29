// Client-safe sniffing of raster image types from magic bytes, shared by every upload
// (brand logo, product images, partner proofs, program materials) so a spoofed Content-Type cannot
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

const u16 = (b: Uint8Array, at: number) => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u32 = (b: Uint8Array, at: number) => u16(b, at) * 0x1_0000 + u16(b, at + 2);
const u16le = (b: Uint8Array, at: number) => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, at: number) => u16le(b, at) | ((b[at + 2] ?? 0) << 16);

function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  let at = 2;
  while (at + 9 < bytes.byteLength) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1] ?? 0;
    // Fill bytes before a marker.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // A start of frame: every C0 to CF but the Huffman (C4), JPG (C8) and arithmetic (CC) tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: u16(bytes, at + 7), height: u16(bytes, at + 5) };
    }
    at += 2 + u16(bytes, at + 2);
  }
  return null;
}

function webpSize(bytes: Uint8Array): { width: number; height: number } | null {
  const chunk = String.fromCharCode(...bytes.subarray(12, 16));
  if (chunk === "VP8X") return { width: u24le(bytes, 24) + 1, height: u24le(bytes, 27) + 1 };
  if (chunk === "VP8 ") {
    return { width: u16le(bytes, 26) & 0x3fff, height: u16le(bytes, 28) & 0x3fff };
  }
  if (chunk === "VP8L") {
    const bits = u16le(bytes, 21) + u16le(bytes, 23) * 0x1_0000;
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

/** Width and height as the file's header gives them, or null when it has none that make sense. */
export function rasterImageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const mime = detectRasterImageMime(bytes);
  const size =
    mime === "image/png"
      ? { width: u32(bytes, 16), height: u32(bytes, 20) }
      : mime === "image/jpeg"
        ? jpegSize(bytes)
        : mime === "image/webp"
          ? webpSize(bytes)
          : null;
  return size && size.width > 0 && size.height > 0 ? size : null;
}
