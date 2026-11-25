import { createHmac } from "node:crypto";
import type { Database } from "../db/index";
import { settings } from "../db/schema/index";

// Proves the integration end to end without a partner:
// 1. The owner opens their page with a secret test code. The snippet reports it like any click,
//    which proves the snippet runs. Nothing is recorded as a click.
// 2. The snippet stores a fixed test click id in its cookie. When the owner then pays on their
//    own site, the click id travels into Stripe like a real one. The payment is never attributed
//    to anyone; it only proves that checkout passes the click to Stripe.

type Executor = Pick<Database, "insert">;

function installHmac(authSecret: string, purpose: string): string {
  return createHmac("sha256", authSecret).update(`betterrewards:${purpose}`).digest("hex");
}

export function installCheckCode(authSecret: string): string {
  return `brcheck${installHmac(authSecret, "install-check").slice(0, 24)}`;
}

/** The click id handed out for the install check (same shape as a real click id). */
export function installCheckClickId(authSecret: string): string {
  return `clk_${installHmac(authSecret, "install-check-click").slice(0, 32)}`;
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

function originMatchesWebsite(origin: string | null, websiteUrl: string | null): boolean {
  if (!origin || !websiteUrl) return true;
  try {
    const incomingHost = new URL(origin).hostname.toLowerCase();
    const configuredHost = new URL(websiteUrl).hostname.toLowerCase().replace(/^www\./, "");
    return incomingHost === configuredHost || incomingHost.endsWith(`.${configuredHost}`);
  } catch {
    return true;
  }
}

export async function recordInstallCheck(db: Database, rawOrigin: string | null, now: Date) {
  const origin = originOf(rawOrigin);
  const [existing] = await db.select({ websiteUrl: settings.websiteUrl }).from(settings);
  const verifiedOrigin = originMatchesWebsite(origin, existing?.websiteUrl ?? null) ? origin : null;
  const values = { installVerifiedAt: now, installVerifiedOrigin: verifiedOrigin };
  await db
    .insert(settings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: settings.id, set: values });
}

/** A Stripe payment carried the install-check click id. */
export async function recordAttributionCheck(db: Executor, now: Date) {
  await db
    .insert(settings)
    .values({ id: 1, attributionVerifiedAt: now })
    .onConflictDoUpdate({ target: settings.id, set: { attributionVerifiedAt: now } });
}
