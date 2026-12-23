import { createHmac, timingSafeEqual } from "node:crypto";
import type { Database } from "../db/index";
import { settings } from "../db/schema/index";
import type { DomainSetup, DomainsBinding } from "../runtime";
import { normalizeTrackingDomain } from "../../lib/links";
import { recordAudit } from "./audit";
import { ServiceError } from "./errors";

// The short-link domain: `https://go.acme.com/<code>`, served by this instance
// (server/tracking/redirect.ts). It is TRACKING_DOMAIN, or what the owner saved in the console. A
// saved one is given to partners only once the owner's browser has reached this instance through
// it, so no partner shares a link that leads nowhere.

type Env = { TRACKING_DOMAIN?: string };
type Row = Pick<typeof settings.$inferSelect, "trackingDomain" | "trackingDomainVerifiedAt">;

/** Read by the check on the domain itself. Codes never contain "/", so none is shadowed. */
export const TRACKING_CHECK_PATH = "/_br/check";

/** The domain partners' links use, or null when there is none that works. */
export function liveTrackingDomain(env: Env, row: Row | null | undefined): string | null {
  if (env.TRACKING_DOMAIN) return env.TRACKING_DOMAIN;
  return row?.trackingDomainVerifiedAt ? row.trackingDomain : null;
}

/** The same, for callers without the settings row at hand. */
export async function readLiveTrackingDomain(
  db: Pick<Database, "select">,
  env: Env,
): Promise<string | null> {
  if (env.TRACKING_DOMAIN) return env.TRACKING_DOMAIN;
  return liveTrackingDomain(env, (await readRow(db)) ?? null);
}

async function readRow(db: Pick<Database, "select">) {
  const [row] = await db
    .select({
      trackingDomain: settings.trackingDomain,
      trackingDomainVerifiedAt: settings.trackingDomainVerifiedAt,
    })
    .from(settings);
  return row;
}

/**
 * Whether requests for `host` are short links. The saved domain counts before it is verified: the
 * check itself arrives on it. The app's own address never reads the database here.
 */
export async function isTrackingHost(
  ctx: { db: Pick<Database, "select">; env: Env & { APP_URL: string } },
  host: string,
): Promise<boolean> {
  if (ctx.env.TRACKING_DOMAIN) return host === ctx.env.TRACKING_DOMAIN;
  if (host === new URL(ctx.env.APP_URL).host) return false;
  return (await readRow(ctx.db))?.trackingDomain === host;
}

/** What the domain answers at TRACKING_CHECK_PATH: only this instance knows it. */
export function trackingDomainToken(authSecret: string, domain: string): string {
  return createHmac("sha256", authSecret)
    .update(`betterrewards:tracking-domain:${domain}`)
    .digest("hex")
    .slice(0, 32);
}

export type TrackingDomainData = {
  domain: string | null;
  /** Set by TRACKING_DOMAIN, so not editable in the console. */
  fromEnvironment: boolean;
  verifiedAt: Date | null;
  /** The host's side of it; null on an instance that takes care of its own domains. */
  setup: DomainSetup | null;
};

/** What the console shows. `domains`: see DomainsBinding. */
export async function trackingDomainData(
  env: Env,
  row: Row | null,
  domains: DomainsBinding | null,
): Promise<TrackingDomainData> {
  if (env.TRACKING_DOMAIN) {
    return { domain: env.TRACKING_DOMAIN, fromEnvironment: true, verifiedAt: null, setup: null };
  }
  const domain = row?.trackingDomain ?? null;
  const setup =
    domain && domains
      ? // The page still opens when the host does not answer.
        await domains.status(domain).catch((error: unknown) => {
          console.error("[domains] could not read the state of the domain", error);
          return null;
        })
      : null;
  return {
    domain,
    fromEnvironment: false,
    verifiedAt: row?.trackingDomainVerifiedAt ?? null,
    setup,
  };
}

const hostOf = (url: string | null | undefined): string | null => {
  try {
    return url ? new URL(url).hostname.toLowerCase() : null;
  } catch {
    return null;
  }
};

const bare = (host: string) => host.replace(/^www\./, "");

type Deps = { db: Database; env: Env & { APP_URL: string }; domains: DomainsBinding | null };

/** Sets (or, with null, removes) the domain. A new one has to be checked before partners get it. */
export async function saveTrackingDomain(
  deps: Deps,
  input: { domain: string | null; actorUserId: string },
): Promise<void> {
  const { db, env, domains } = deps;
  if (env.TRACKING_DOMAIN) {
    throw new ServiceError("managed_by_env", "TRACKING_DOMAIN is set in the environment", 409);
  }
  const domain = input.domain?.trim() ? normalizeTrackingDomain(input.domain) : null;
  if (input.domain?.trim() && !domain) {
    throw new ServiceError("invalid_domain", "Use a domain such as go.example.com", 400);
  }
  const [row] = await db
    .select({ current: settings.trackingDomain, websiteUrl: settings.websiteUrl })
    .from(settings);
  const current = row?.current ?? null;
  if (current === domain) {
    // Saved again: the host may have lost it, or refused it the first time.
    if (domain && domains) await connect(domains, domain);
    return;
  }
  if (domain) {
    const website = hostOf(row?.websiteUrl);
    if (domain === hostOf(env.APP_URL)) {
      throw new ServiceError("domain_is_app", "That is the address of this console", 400);
    }
    // Every other page of the domain would be "Link not found".
    if (website && bare(domain) === bare(website)) {
      throw new ServiceError(
        "domain_is_website",
        `${domain} is your website. Use a subdomain of its own, such as go.${bare(website)}`,
        400,
      );
    }
    if (domains) await connect(domains, domain);
  }
  const values = { trackingDomain: domain, trackingDomainVerifiedAt: null };
  await db
    .insert(settings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: [settings.tenantId, settings.id], set: values });
  await recordAudit(db, {
    type: "links.tracking_domain_saved",
    actorUserId: input.actorUserId,
    subjectType: "settings",
    subjectId: "1",
    data: { domain, previous: current },
  });
  if (current && domains) {
    // Already unused here; the host can clean up later if it fails now.
    await domains
      .disconnect(current)
      .catch((error: unknown) => console.error("[domains] could not disconnect", error));
  }
}

async function connect(domains: DomainsBinding, domain: string): Promise<void> {
  const result = await domains.connect(domain).catch((error: unknown) => {
    console.error("[domains] could not connect", error);
    throw new ServiceError(
      "domain_not_connected",
      `Could not connect ${domain} right now. Try again in a few minutes`,
      503,
    );
  });
  if (result.ok) return;
  throw result.reason === "taken"
    ? new ServiceError("domain_taken", `${domain} is already used by another program`, 409)
    : new ServiceError("domain_not_allowed", `${domain} cannot be used here`, 400);
}

/**
 * The owner's browser read `token` from the domain, over https: DNS, certificate and routing work.
 * The browser asks rather than this server, which often cannot reach its own public address.
 */
export async function verifyTrackingDomain(
  deps: { db: Database; authSecret: string; now: Date },
  input: { domain: string; token: string; actorUserId: string },
): Promise<boolean> {
  const row = await readRow(deps.db);
  const domain = row?.trackingDomain;
  if (!domain || domain !== input.domain) return false;
  const expected = Buffer.from(trackingDomainToken(deps.authSecret, domain));
  const given = Buffer.from(input.token.trim());
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  if (row.trackingDomainVerifiedAt) return true;
  await deps.db.update(settings).set({ trackingDomainVerifiedAt: deps.now });
  await recordAudit(deps.db, {
    type: "links.tracking_domain_verified",
    actorUserId: input.actorUserId,
    subjectType: "settings",
    subjectId: "1",
    data: { domain },
  });
  return true;
}
