import { createHash } from "node:crypto";
import type { Database } from "../db/index";
import { settings } from "../db/schema/index";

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
