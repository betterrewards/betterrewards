import { randomBytes } from "node:crypto";
import { parseDomainList, readReferralCode, referralParams } from "@betterrewards/sdk";
import type { Database } from "../db/index";
import { settings } from "../db/schema/index";
import {
  legacyParamError,
  MAX_OUTBOUND_DOMAINS,
  parseShortLinkTemplate,
  shortLinkFor,
} from "../../lib/links";
import {
  assertSafeOutboundUrl,
  type DnsLookup,
  isNetworkFetch,
  isPublicHttpsUrl,
  outboundFetch,
} from "../url-safety";
import { recordAudit } from "./audit";
import { ServiceError } from "./errors";

// Referral link settings: legacy query parameters (append-only) and the custom short link
// template. The short link itself is a redirect on the owner's site; this instance only shows
// it to partners and can check that the redirect is in place.

export type LinkSettings = {
  legacyParams: string[];
  outboundDomains: string[];
  shortLinkTemplate: string | null;
  shortLinkVerifiedAt: Date | null;
};

async function upsert(db: Database, values: Partial<typeof settings.$inferInsert>) {
  await db
    .insert(settings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: [settings.tenantId, settings.id], set: values });
}

export async function getLinkSettings(db: Pick<Database, "select">): Promise<LinkSettings> {
  const [row] = await db
    .select({
      legacyParams: settings.legacyReferralParams,
      outboundDomains: settings.outboundDomains,
      shortLinkTemplate: settings.shortLinkTemplate,
      shortLinkVerifiedAt: settings.shortLinkVerifiedAt,
    })
    .from(settings);
  return {
    legacyParams: row?.legacyParams ?? [],
    outboundDomains: row?.outboundDomains ?? [],
    shortLinkTemplate: row?.shortLinkTemplate ?? null,
    shortLinkVerifiedAt: row?.shortLinkVerifiedAt ?? null,
  };
}

/** The parameters accepted once these are added, or an error that says which one cannot be. */
export function withLegacyParams(existing: readonly string[], added: readonly string[]): string[] {
  const next = [...existing];
  for (const raw of added) {
    const name = raw.trim().toLowerCase();
    if (!name || next.includes(name)) continue;
    const error = legacyParamError(name, next);
    if (error) {
      throw new ServiceError(
        `param_${error}`,
        error === "too_many"
          ? "At most 5 extra parameters"
          : error === "reserved"
            ? `"${name}" is reserved`
            : `"${name}": use lowercase letters, digits, - and _`,
        400,
      );
    }
    next.push(name);
  }
  return next;
}

/** Of the parameters another tool used, the ones that can and still have to be added. */
export function missingLegacyParams(
  existing: readonly string[],
  candidates: readonly string[],
): string[] {
  const next = [...existing];
  for (const raw of candidates) {
    const name = raw.trim().toLowerCase();
    if (legacyParamError(name, next) === null) next.push(name);
  }
  return next.slice(existing.length);
}

/** Adds legacy parameters. Existing ones are never removed: old links keep working. */
export async function addLegacyParams(
  db: Database,
  input: { params: readonly string[]; actorUserId: string },
): Promise<string[]> {
  const { legacyParams } = await getLinkSettings(db);
  const next = withLegacyParams(legacyParams, input.params);
  if (next.length === legacyParams.length) return legacyParams;
  await upsert(db, { legacyReferralParams: next });
  await recordAudit(db, {
    type: "links.legacy_params_added",
    actorUserId: input.actorUserId,
    subjectType: "settings",
    subjectId: "1",
    data: { added: next.slice(legacyParams.length) },
  });
  return next;
}

/**
 * The owner's other domains (for example the app on another domain). Unlike legacy
 * parameters they can change: they only decide which links the snippet decorates.
 */
export async function saveOutboundDomains(
  db: Database,
  input: { domains: string[]; actorUserId: string },
): Promise<string[]> {
  const domains = parseDomainList(input.domains.join(","));
  const rejected = input.domains.filter(
    (value) => value.trim() && parseDomainList(value).length === 0,
  );
  if (rejected.length > 0) {
    throw new ServiceError("invalid_domain", `Not a domain: ${rejected.join(", ")}`, 400);
  }
  if (domains.length > MAX_OUTBOUND_DOMAINS) {
    throw new ServiceError("too_many_domains", `At most ${MAX_OUTBOUND_DOMAINS} domains`, 400);
  }
  await upsert(db, { outboundDomains: domains });
  await recordAudit(db, {
    type: "links.outbound_domains_saved",
    actorUserId: input.actorUserId,
    subjectType: "settings",
    subjectId: "1",
    data: { domains },
  });
  return domains;
}

/** Sets (or clears) the custom short link template. A change needs a new check. */
export async function saveShortLinkTemplate(
  db: Database,
  input: { template: string | null; actorUserId: string },
): Promise<void> {
  const template = input.template?.trim() || null;
  if (template && !parseShortLinkTemplate(template)) {
    throw new ServiceError(
      "invalid_template",
      "Use https://your-site.com/r/{code}: https, a fixed path, and {code} at the end",
      400,
    );
  }
  const current = await getLinkSettings(db);
  if (current.shortLinkTemplate === template) return;
  await upsert(db, { shortLinkTemplate: template, shortLinkVerifiedAt: null });
  await recordAudit(db, {
    type: "links.short_link_saved",
    actorUserId: input.actorUserId,
    subjectType: "settings",
    subjectId: "1",
    data: { template },
  });
}

export type ShortLinkCheck =
  | { ok: true; location: string }
  | { ok: false; reason: "not_configured" | "unreachable" }
  | { ok: false; reason: "no_redirect"; status: number }
  | { ok: false; reason: "wrong_target"; status: number; location: string };

/**
 * Requests the short link for a throwaway code without following the redirect, and checks
 * that it points at ?via=<code> (or an accepted legacy parameter). Nothing is recorded as a
 * click: the redirect never reaches the snippet.
 */
export async function checkShortLink(
  db: Database,
  deps: { fetch: typeof fetch; now: Date; lookup?: DnsLookup },
): Promise<ShortLinkCheck> {
  const { shortLinkTemplate, legacyParams } = await getLinkSettings(db);
  const testCode = `brtest${randomBytes(3).toString("hex")}`;
  const url = shortLinkTemplate ? shortLinkFor(shortLinkTemplate, testCode) : null;
  if (!url || !isPublicHttpsUrl(url)) return { ok: false, reason: "not_configured" };
  const network = isNetworkFetch(deps.fetch);
  try {
    await assertSafeOutboundUrl(url, {
      allowHttp: false,
      resolveDns: network,
      lookup: deps.lookup,
    });
  } catch {
    return { ok: false, reason: "unreachable" };
  }

  let response: Response;
  try {
    // Real requests connect only to the addresses that pass the check (no DNS rebinding).
    response = await (network ? outboundFetch : deps.fetch)(url, {
      method: "GET",
      redirect: "manual",
      headers: { "user-agent": "betterrewards-link-check" },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  const header = response.headers.get("location");
  if (response.status < 300 || response.status >= 400 || !header) {
    return { ok: false, reason: "no_redirect", status: response.status };
  }
  const location = new URL(header, url).toString();
  const code = readReferralCode(new URL(location).search, referralParams(legacyParams.join(",")));
  if (code?.toLowerCase() !== testCode) {
    return { ok: false, reason: "wrong_target", status: response.status, location };
  }
  await upsert(db, { shortLinkVerifiedAt: deps.now });
  return { ok: true, location };
}
