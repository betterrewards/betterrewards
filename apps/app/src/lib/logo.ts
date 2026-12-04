// Client-safe brand logo constants and URL helpers.

export const LOGO_ALLOWED_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;

export type LogoAllowedMime = (typeof LOGO_ALLOWED_MIMES)[number];

export const LOGO_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB (server limit)

/** Max raw file size accepted in the browser before automatic resizing/compression. */
export const LOGO_CLIENT_MAX_RAW_BYTES = 15 * 1024 * 1024; // 15 MiB

/** Longest edge in pixels for compressed brand logos (sharp on Retina, emails, and OG tags). */
export const LOGO_MAX_DIMENSION = 512;

export const BRAND_LOGO_PATH = "/api/brand/logo";

export const LOGO_ACCEPT = LOGO_ALLOWED_MIMES.join(",");

/** Computes aspect-preserving target dimensions without upscaling small logos. */
export function computeLogoDimensions(
  width: number,
  height: number,
  maxDimension = LOGO_MAX_DIMENSION,
): { width: number; height: number; resized: boolean } {
  const longest = Math.max(width, height);
  if (longest <= maxDimension || width <= 0 || height <= 0) {
    return { width, height, resized: false };
  }
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    resized: true,
  };
}

/** True when any pixel in an RGBA buffer has alpha < 255. */
export function hasTransparentPixels(rgba: Uint8ClampedArray): boolean {
  for (let i = 3; i < rgba.length; i += 4) {
    if ((rgba[i] ?? 255) < 255) return true;
  }
  return false;
}

/** True when `url` points to an instance-hosted uploaded logo (`/api/brand/logo`). */
export function isManagedLogoUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    return new URL(trimmed).pathname === BRAND_LOGO_PATH;
  } catch {
    return false;
  }
}

/** True when `url` is safe to render as a brand logo preview (`https://` or local managed upload). */
export function isDisplayableLogoUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("https://")) return true;
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.pathname === BRAND_LOGO_PATH
    );
  } catch {
    return false;
  }
}
