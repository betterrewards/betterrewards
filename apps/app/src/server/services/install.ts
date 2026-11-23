import { createHmac } from "node:crypto";
import type { Database } from "../db/index";
import { settings } from "../db/schema/index";

// Proves the snippet runs on the owner's site: the owner opens their page with a secret test
// code, and the snippet reports it like any click. Nothing is recorded as a click.

export function installCheckCode(authSecret: string): string {
  const digest = createHmac("sha256", authSecret)
    .update("betterrewards:install-check")
    .digest("hex");
  return `brcheck${digest.slice(0, 24)}`;
}

function originOf(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

export async function recordInstallCheck(db: Database, rawOrigin: string | null, now: Date) {
  const values = { installVerifiedAt: now, installVerifiedOrigin: originOf(rawOrigin) };
  await db
    .insert(settings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: settings.id, set: values });
}
