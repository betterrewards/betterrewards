import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  BRAND_LOGO_PATH,
  LOGO_ALLOWED_MIMES,
  LOGO_MAX_BYTES,
  type LogoAllowedMime,
} from "../../lib/logo";
import type { Database } from "../db/index";
import { brandLogos, settings } from "../db/schema/index";
import { recordAudit } from "./audit";
import { ServiceError } from "./errors";

// What partners see of the company running this instance.

export const termsVersion = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 12);

export async function getBranding(db: Database) {
  const [row] = await db.select().from(settings);
  return {
    name: row?.businessName ?? "",
    logoUrl: row?.logoUrl ?? null,
    websiteUrl: row?.websiteUrl ?? null,
    about: row?.about ?? null,
  };
}

/** The partner agreement, if the owner wrote one. */
export async function partnerAgreement(db: Database) {
  const [row] = await db.select({ text: settings.partnerTerms }).from(settings);
  const text = row?.text?.trim();
  return text ? { text, version: termsVersion(text) } : null;
}

/** Sniffs magic bytes so spoofed Content-Type headers cannot smuggle HTML/SVG/scripts as logos. */
export function detectAllowedLogoMime(bytes: Uint8Array): LogoAllowedMime | null {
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

function normalizeDeclaredMime(raw: string): string {
  const lowered = raw.trim().toLowerCase();
  if (lowered === "image/jpg") return "image/jpeg";
  return lowered;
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
  const declaredMime = normalizeDeclaredMime(input.mimeType);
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
  const dataBase64 = Buffer.from(input.bytes).toString("base64");
  const now = new Date();

  await db.transaction(async (tx) => {
    await tx
      .insert(brandLogos)
      .values({
        id: 1,
        mimeType: detectedMime,
        sizeBytes: input.bytes.byteLength,
        hash,
        dataBase64,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: brandLogos.id,
        set: {
          mimeType: detectedMime,
          sizeBytes: input.bytes.byteLength,
          hash,
          dataBase64,
          updatedAt: now,
        },
      });
    await tx.insert(settings).values({ id: 1, logoUrl }).onConflictDoUpdate({
      target: settings.id,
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
