import { createHmac } from "node:crypto";
import { isHostnameOnSite } from "../../lib/links";
import type { Database, Executor } from "../db/index";
import { settings } from "../db/schema/index";
import { emitChange, instanceChanged } from "./change-events";

// Proves the integration end to end without a partner:
// 1. The owner opens their page with a secret test code. The snippet reports it like any click,
//    which proves the snippet runs. Nothing is recorded as a click.
// 2. The snippet stores a fixed test click id in its cookie. When the owner then pays on their
//    own site, the click id travels into Stripe like a real one. The payment is never attributed
//    to anyone; it only proves that checkout passes the click to Stripe.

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
    // The shared site-host rule (lib/links): same host, or a subdomain of it, `www.` aside.
    return isHostnameOnSite(new URL(origin).hostname, new URL(websiteUrl).hostname);
  } catch {
    return true;
  }
}

/** The snippet reported. Readers of the Admin API are told when that changes what it says. */
export async function recordInstallCheck(db: Database, rawOrigin: string | null, now: Date) {
  const origin = originOf(rawOrigin);
  const [existing] = await db
    .select({
      websiteUrl: settings.websiteUrl,
      verifiedAt: settings.installVerifiedAt,
      verifiedOrigin: settings.installVerifiedOrigin,
    })
    .from(settings);
  const verifiedOrigin = originMatchesWebsite(origin, existing?.websiteUrl ?? null) ? origin : null;
  const values = { installVerifiedAt: now, installVerifiedOrigin: verifiedOrigin };
  await db
    .insert(settings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: [settings.tenantId, settings.id], set: values });
  if (!existing?.verifiedAt || existing.verifiedOrigin !== verifiedOrigin) {
    await emitChange(db, instanceChanged, now);
  }
}

/** A Stripe payment carried the install-check click id. */
export async function recordAttributionCheck(db: Executor, now: Date) {
  const [existing] = await db.select({ at: settings.attributionVerifiedAt }).from(settings);
  await db
    .insert(settings)
    .values({ id: 1, attributionVerifiedAt: now })
    .onConflictDoUpdate({
      target: [settings.tenantId, settings.id],
      set: { attributionVerifiedAt: now },
    });
  // Sent once the caller's transaction commits (deliverWebhooksSoon), or at the next delivery run.
  if (!existing?.at) await emitChange(db, instanceChanged);
}
