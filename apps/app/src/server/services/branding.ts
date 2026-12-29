import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  BRAND_LOGO_PATH,
  LOGO_ALLOWED_MIMES,
  LOGO_MAX_BYTES,
  type LogoAllowedMime,
} from "../../lib/logo";
import { detectRasterImageMime, normalizeDeclaredImageMime } from "../../lib/image-sniff";
import type { Database } from "../db/index";
import { brandLogos, settings } from "../db/schema/index";
import { recordAudit } from "./audit";
import { ServiceError } from "./errors";
import { readSettings } from "./settings";

// What partners see of the company running this instance.

export const termsVersion = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 12);

export async function getBranding(db: Database) {
  const row = await readSettings(db);
  return {
    name: row?.businessName ?? "",
    logoUrl: row?.logoUrl ?? null,
    websiteUrl: row?.websiteUrl ?? null,
    tagline: row?.tagline ?? null,
    about: row?.about ?? null,
    contactEmail: row?.contactEmail ?? null,
  };
}

/** The partner agreement, if the owner wrote one. */
export async function partnerAgreement(db: Database) {
  const [row] = await db.select({ text: settings.partnerTerms }).from(settings);
  const text = row?.text?.trim();
  return text ? { text, version: termsVersion(text) } : null;
}

/** Sniffs magic bytes so spoofed Content-Type headers cannot smuggle HTML/SVG/scripts as logos.
 * The sniff itself lives with the other image uploads (`lib/image-sniff`). */
export const detectAllowedLogoMime = detectRasterImageMime;

export function buildBrandLogoUrl(appUrl: string, hash: string): string {
  return new URL(`${BRAND_LOGO_PATH}?v=${encodeURIComponent(hash)}`, appUrl).toString();
}

export function isOwnBrandLogoUrl(logoUrl: string, appUrl: string): boolean {
  try {
    const parsed = new URL(logoUrl);
    const app = new URL(appUrl);
    return parsed.origin === app.origin && parsed.pathname === BRAND_LOGO_PATH;
  } catch {
    return false;
  }
}

export type UploadedBrandLogo = {
  logoUrl: string;
  mimeType: LogoAllowedMime;
  sizeBytes: number;
  hash: string;
};

export async function uploadBrandLogo(
  db: Database,
  input: {
    appUrl: string;
    actorUserId: string;
    mimeType: string;
    bytes: Uint8Array;
  },
): Promise<UploadedBrandLogo> {
  if (input.bytes.byteLength === 0) {
    throw new ServiceError("invalid_file", "File is empty", 400);
  }
  if (input.bytes.byteLength > LOGO_MAX_BYTES) {
    throw new ServiceError("file_too_large", "Logo must be 2 MB or smaller", 413);
  }
  const detectedMime = detectAllowedLogoMime(input.bytes);
  const declaredMime = normalizeDeclaredImageMime(input.mimeType);
  if (
    !detectedMime ||
    !LOGO_ALLOWED_MIMES.some((allowed) => allowed === detectedMime) ||
    (declaredMime && declaredMime !== "application/octet-stream" && declaredMime !== detectedMime)
  ) {
    throw new ServiceError(
      "unsupported_file_type",
      "Only PNG, JPEG, and WebP images are supported",
      400,
    );
  }
  const hash = createHash("sha256").update(input.bytes).digest("hex").slice(0, 12);
  const logoUrl = buildBrandLogoUrl(input.appUrl, hash);
  const data = Buffer.from(input.bytes);
  const now = new Date();

  await db.transaction(async (tx) => {
    await tx
      .insert(brandLogos)
      .values({
        id: 1,
        mimeType: detectedMime,
        sizeBytes: input.bytes.byteLength,
        hash,
        data,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [brandLogos.tenantId, brandLogos.id],
        set: {
          mimeType: detectedMime,
          sizeBytes: input.bytes.byteLength,
          hash,
          data,
          updatedAt: now,
        },
      });
    await tx
      .insert(settings)
      .values({ id: 1, logoUrl })
      .onConflictDoUpdate({
        target: [settings.tenantId, settings.id],
        set: { logoUrl },
      });
    await recordAudit(tx, {
      type: "brand.logo_uploaded",
      actorUserId: input.actorUserId,
      data: { mimeType: detectedMime, sizeBytes: input.bytes.byteLength, hash },
    });
  });

  return { logoUrl, mimeType: detectedMime, sizeBytes: input.bytes.byteLength, hash };
}

export async function getBrandLogo(db: Database) {
  const [logo] = await db.select().from(brandLogos).where(eq(brandLogos.id, 1));
  return logo ?? null;
}

export async function deleteBrandLogo(db: Database, actorUserId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(brandLogos).where(eq(brandLogos.id, 1));
    await tx.update(settings).set({ logoUrl: null }).where(eq(settings.id, 1));
    await recordAudit(tx, {
      type: "brand.logo_removed",
      actorUserId,
    });
  });
}
