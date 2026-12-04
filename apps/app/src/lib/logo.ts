// Client-safe brand logo constants and URL helpers.

export const LOGO_ALLOWED_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;

export type LogoAllowedMime = (typeof LOGO_ALLOWED_MIMES)[number];

export const LOGO_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB

export const BRAND_LOGO_PATH = "/api/brand/logo";

export const LOGO_ACCEPT = LOGO_ALLOWED_MIMES.join(",");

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
