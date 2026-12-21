// Client-safe helpers for program materials: the copy partners post as-is.
//
// Text materials may contain `{link}` (the partner's own link: their short link when
// there is one, else the `?via=` link) and `{code}` (their referral code). Links are
// pages on the program's own site; the portal stamps each partner's `?via=` onto them
// with `buildPartnerMaterialLink` (lib/links). Images are served from
// `/api/materials/$id`, gated on the staff/approved-partner check there.

import { isHostnameOnSite } from "./links";

export const MATERIAL_KINDS = ["image", "text", "link"] as const;

export type MaterialKind = (typeof MATERIAL_KINDS)[number];

export const MAX_MATERIALS_PER_PROGRAM = 50;
export const MATERIAL_TITLE_MAX = 120;
export const MATERIAL_BODY_MAX = 4000;
export const MATERIAL_URL_MAX = 2048;
export const MATERIAL_IMAGE_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB, as the brand logo limit

const PLACEHOLDER = /\{link\}|\{code\}/g;

/**
 * Fills `{link}` and `{code}` in a text material, every occurrence, in one pass:
 * values are inserted literally (a `$&` in a link is not a pattern) and an inserted
 * value is never scanned again (a code containing `{link}` stays as written).
 * Unknown `{things}` stay as written, and a placeholder whose value is not known
 * (no link for this partner) is left in place for the caller to notice.
 */
export function fillMaterialText(
  body: string,
  values: { link: string | null; code: string | null },
): string {
  return body.replace(PLACEHOLDER, (match) => {
    const value = match === "{link}" ? values.link : values.code;
    return value ?? match;
  });
}

/** Whether the text needs the partner's link (its copy button depends on having one). */
export function materialTextNeedsLink(body: string): boolean {
  return body.includes("{link}");
}

/**
 * Whether a stored material URL still belongs to the program's site, so it can be
 * offered to partners. Has to be re-checked when the program's landing page moves:
 * the same host (a leading `www.` on the destination ignored) or a subdomain of it,
 * on the same port, over https (http only where the destination itself is http) and
 * without credentials in the URL.
 */
export function isMaterialUrlOnProgramSite(url: string, destinationUrl: string): boolean {
  return validateMaterialUrl(url, destinationUrl) !== null;
}

export type MaterialUrlProblem = "invalid" | "credentials" | "scheme" | "site";

/** Why a URL cannot be a material link for this program, or null when it can. */
export function materialUrlProblem(url: string, destinationUrl: string): MaterialUrlProblem | null {
  let target: URL;
  let destination: URL;
  try {
    target = new URL(url);
    destination = new URL(destinationUrl);
  } catch {
    return "invalid";
  }
  if (target.username || target.password) return "credentials";
  if (target.protocol === "http:") {
    if (destination.protocol !== "http:") return "scheme";
  } else if (target.protocol !== "https:") {
    return "scheme";
  }
  if (!isHostnameOnSite(target.hostname, destination.hostname)) return "site";
  // URL.port is "" for the scheme's default port, so this also rejects a stray
  // non-default port while accepting an explicit default one.
  if (target.port !== destination.port) return "site";
  return null;
}

/**
 * The saved form of a material URL, or null when it cannot be offered: drops any
 * `via` a partner link may carry (each partner's own is stamped on at copy time).
 * Shares the rule with the stale-link check, so a link saved today is judged the
 * same way after the destination moves.
 */
export function validateMaterialUrl(url: string, destinationUrl: string): string | null {
  if (materialUrlProblem(url, destinationUrl) !== null) return null;
  const target = new URL(url);
  target.searchParams.delete("via");
  return target.toString();
}

/** Whether an `If-None-Match` header matches this hash (quoted, weak, list, or `*`). */
export function materialEtagMatches(header: string | null, hash: string): boolean {
  if (!header) return false;
  const wanted = `"${hash}"`;
  return header
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === "*" || part === wanted || part === `W/${wanted}`);
}

/** A safe download/preview file name from the material id and its sniffed type. */
export function materialFileName(id: string, mimeType: string): string {
  const extension = mimeType === "image/png" ? "png" : mimeType === "image/jpeg" ? "jpg" : "webp";
  const safeId = id.replace(/[^A-Za-z0-9_-]/g, "_") || "material";
  return `${safeId}.${extension}`;
}
