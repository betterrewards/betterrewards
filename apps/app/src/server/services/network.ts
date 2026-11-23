import { isProgramOpen } from "@betterrewards/core";
import {
  type AggregateReport,
  consentAssertionSchema,
  createProtocolClient,
  fetchWellKnown,
  importPublicKey,
  type Key,
  type Listing,
  PATHS,
  ProtocolError,
  publicKeyFromPrivateKey,
  verifyToken,
} from "@betterrewards/protocol";
import {
  and,
  asc,
  count,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  sum,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { Database } from "../db/index";
import {
  clicks,
  commissionEntries,
  networkApplications,
  networkConnection,
  partners,
  programs,
  referrals,
  settings,
} from "../db/schema/index";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";
import { createPartner } from "./partners";
import type { StripeAccount } from "../stripe/account";

// Optional connection to a betterrewards network. Off unless NETWORK_URL and
// NETWORK_PRIVATE_KEY are both set. What leaves the instance: program terms of programs the
// owner lists, application decisions, and daily counts. Never customer data, Stripe ids,
// revenue per customer or payout details. Partner email reaches the instance only after the
// partner agrees on the network (a signed consent assertion).

export type NetworkConfig = {
  networkUrl: string;
  privateKey: string;
  /** The key being rotated away from (NETWORK_PREVIOUS_PRIVATE_KEY), until the rotation. */
  previousPrivateKey: string | null;
  appUrl: string;
};

export type NetworkDeps = {
  fetch?: typeof fetch;
  now?: () => Date;
};

/** Null when the integration is off. */
export function networkConfig(env: {
  NETWORK_URL?: string;
  NETWORK_PRIVATE_KEY?: string;
  NETWORK_PREVIOUS_PRIVATE_KEY?: string;
  APP_URL: string;
}): NetworkConfig | null {
  if (!env.NETWORK_URL || !env.NETWORK_PRIVATE_KEY) return null;
  return {
    networkUrl: new URL(env.NETWORK_URL).origin,
    privateKey: env.NETWORK_PRIVATE_KEY,
    previousPrivateKey: env.NETWORK_PREVIOUS_PRIVATE_KEY ?? null,
    appUrl: env.APP_URL,
  };
}

/**
 * The private key matching the public key the network knows: NETWORK_PRIVATE_KEY, or during a
 * rotation NETWORK_PREVIOUS_PRIVATE_KEY (so syncing continues until the owner rotates).
 */
async function signingKey(config: NetworkConfig, registeredPublicKey: string): Promise<string> {
  if ((await publicKeyFromPrivateKey(config.privateKey)) === registeredPublicKey) {
    return config.privateKey;
  }
  if (
    config.previousPrivateKey &&
    (await publicKeyFromPrivateKey(config.previousPrivateKey)) === registeredPublicKey
  ) {
    return config.previousPrivateKey;
  }
  throw new ServiceError(
    "key_mismatch",
    "NETWORK_PRIVATE_KEY is not the registered key. Put the old key in NETWORK_PREVIOUS_PRIVATE_KEY and rotate, or reconnect.",
  );
}

async function getConnection(db: Database) {
  const [row] = await db.select().from(networkConnection);
  return row ?? null;
}

function clientFor(
  config: NetworkConfig,
  deps: NetworkDeps,
  instanceId?: string,
  privateKey = config.privateKey,
) {
  return createProtocolClient({
    baseUrl: config.networkUrl,
    privateKey,
    instanceId,
    fetch: deps.fetch,
    now: deps.now,
  });
}

/** Settings → Network. */
export async function networkStatus(db: Database, env: Parameters<typeof networkConfig>[0]) {
  const config = networkConfig(env);
  const connection = await getConnection(db);
  const publicKey = config ? await publicKeyFromPrivateKey(config.privateKey) : null;
  const previousPublicKey = config?.previousPrivateKey
    ? await publicKeyFromPrivateKey(config.previousPrivateKey).catch(() => null)
    : null;
  return {
    networkUrl: env.NETWORK_URL ?? null,
    keyConfigured: Boolean(env.NETWORK_PRIVATE_KEY),
    enabled: config !== null,
    connection: connection
      ? {
          instanceId: connection.instanceId,
          networkUrl: connection.networkUrl,
          status: connection.status,
          keyMatches: connection.publicKey === publicKey,
          /** The old key is configured and still registered: the owner can rotate. */
          canRotate:
            connection.status === "connected" &&
            connection.publicKey !== publicKey &&
            connection.publicKey === previousPublicKey,
          lastSyncAt: connection.lastSyncAt,
          lastError: connection.lastError,
          lastReportDay: connection.lastReportDay,
          connectedAt: connection.connectedAt,
        }
      : null,
    pendingApplications: await db.$count(
      networkApplications,
      eq(networkApplications.status, "pending"),
    ),
  };
}

/** Registers this instance with the network using a one-time code from the company console. */
export async function connectNetwork(
  db: Database,
  config: NetworkConfig | null,
  input: { code: string; actorUserId: string },
  deps: NetworkDeps = {},
) {
  if (!config) {
    throw new ServiceError("network_off", "Set NETWORK_URL and NETWORK_PRIVATE_KEY first");
  }
  const existing = await getConnection(db);
  if (existing?.status === "connected") {
    throw new ServiceError("already_connected", "Already connected; disconnect first");
  }
  const [config_] = await db.select({ businessName: settings.businessName }).from(settings);
  const publicKey = await publicKeyFromPrivateKey(config.privateKey);
  const client = clientFor(config, deps);
  let instanceId: string;
  try {
    ({ instanceId } = await client.register({
      code: input.code.trim().toUpperCase(),
      publicKey,
      appUrl: config.appUrl,
      name: config_?.businessName || new URL(config.appUrl).hostname,
    }));
  } catch (error) {
    if (error instanceof ProtocolError) throw new ServiceError(error.code, error.message);
    throw error;
  }
  const values = {
    networkUrl: config.networkUrl,
    instanceId,
    publicKey,
    status: "connected" as const,
    applicationsCursor: "0",
    listingsHash: null,
    lastError: null,
  };
  await db
    .insert(networkConnection)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: networkConnection.id, set: values });
  await recordAudit(db, {
    type: "network.connected",
    actorUserId: input.actorUserId,
    data: { networkUrl: config.networkUrl, instanceId },
  });
  return { instanceId };
}

export async function disconnectNetwork(
  db: Database,
  config: NetworkConfig | null,
  actorUserId: string,
  deps: NetworkDeps = {},
) {
  const connection = await getConnection(db);
  if (!connection || connection.status !== "connected") throw notFound("Network connection");
  if (config) {
    try {
      const key = await signingKey(config, connection.publicKey);
      await clientFor(config, deps, connection.instanceId, key).disconnect();
    } catch (error) {
      // A revoked or unreachable network, or a lost key, should not keep the owner connected.
      const expected =
        error instanceof ProtocolError ||
        error instanceof TypeError ||
        error instanceof ServiceError;
      if (!expected) throw error;
    }
  }
  await db
    .update(networkConnection)
    .set({ status: "disconnected" })
    .where(eq(networkConnection.id, 1));
  await recordAudit(db, { type: "network.disconnected", actorUserId });
}

/** Programs the owner chose to list, in the protocol's shape. */
export async function listingsToPublish(db: Database, at = new Date()): Promise<Listing[]> {
  const rows = await db
    .select()
    .from(programs)
    .where(
      and(
        eq(programs.status, "active"),
        eq(programs.networkListed, true),
        or(isNull(programs.endsAt), gt(programs.endsAt, at)),
      ),
    )
    .orderBy(asc(programs.createdAt))
    .limit(100);
  return rows.map((program) => ({
    programId: program.id,
    name: program.name,
    description: program.description?.slice(0, 2000) ?? null,
    rate:
      program.rateType === "percent"
        ? { type: "percent", bps: program.rateBps ?? 0 }
        : {
            type: "flat",
            amount: program.rateAmount ?? 1,
            currency: program.rateCurrency ?? "usd",
          },
    duration:
      program.durationKind === "fixed_months"
        ? { kind: "fixed_months", months: program.durationMonths ?? 1 }
        : { kind: program.durationKind },
    holdDays: program.holdDays,
    discountBps: program.discountBps && program.discountBps > 0 ? program.discountBps : null,
    landingUrl: program.destinationUrl,
  }));
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Buffer.from(digest).toString("hex");
}

/**
 * One sync round (worker, every few minutes): publish changed listings, pull new applications,
 * send pending decisions. No-op when the integration is off or not connected.
 */
export async function syncNetwork(
  db: Database,
  config: NetworkConfig | null,
  deps: NetworkDeps = {},
) {
  const connection = await getConnection(db);
  if (!config || connection?.status !== "connected") return { skipped: true as const };
  const now = deps.now ?? (() => new Date());
  try {
    const client = clientFor(
      config,
      deps,
      connection.instanceId,
      await signingKey(config, connection.publicKey),
    );
    const listings = await listingsToPublish(db, now());
    const hash = await sha256(JSON.stringify(listings));
    let published = false;
    if (hash !== connection.listingsHash) {
      await client.upsertListings({ listings });
      await db
        .update(networkConnection)
        .set({ listingsHash: hash })
        .where(eq(networkConnection.id, 1));
      published = true;
    }

    let cursor = connection.applicationsCursor;
    let received = 0;
    for (let page = 0; page < 20; page++) {
      const result = await client.pullApplications(cursor);
      if (result.applications.length > 0) {
        const known = await db
          .select({ id: programs.id })
          .from(programs)
          .where(inArray(programs.id, [...new Set(result.applications.map((a) => a.programId))]));
        const programIds = new Set(known.map((row) => row.id));
        const rows = result.applications
          .filter((application) => programIds.has(application.programId))
          .map((application) => ({
            id: application.applicationId,
            programId: application.programId,
            profileId: application.profileId,
            displayName: application.displayName,
            verified: application.verified,
            channels: application.channels.map((c) => ({ url: c.url, type: c.type ?? "Other" })),
            note: application.note,
            reputation: application.reputation ?? null,
            appliedAt: new Date(application.createdAt),
          }));
        if (rows.length) await db.insert(networkApplications).values(rows).onConflictDoNothing();
        received += rows.length;
      }
      cursor = result.cursor;
      await db
        .update(networkConnection)
        .set({ applicationsCursor: cursor })
        .where(eq(networkConnection.id, 1));
      if (result.applications.length < 100) break;
    }

    const decisions = await db
      .select({ id: networkApplications.id, status: networkApplications.status })
      .from(networkApplications)
      .where(
        and(
          inArray(networkApplications.status, ["approved", "rejected"]),
          isNull(networkApplications.decisionSentAt),
        ),
      )
      .limit(100);
    for (const decision of decisions) {
      if (decision.status === "pending") continue;
      try {
        await client.decide(decision.id, { decision: decision.status });
      } catch (error) {
        // Withdrawn on the network meanwhile: nothing more to send.
        if (!(error instanceof ProtocolError) || (error.status !== 404 && error.status !== 409)) {
          throw error;
        }
      }
      await db
        .update(networkApplications)
        .set({ decisionSentAt: now() })
        .where(eq(networkApplications.id, decision.id));
    }

    await db
      .update(networkConnection)
      .set({ lastSyncAt: now(), lastError: null })
      .where(eq(networkConnection.id, 1));
    return { skipped: false as const, published, received, decisions: decisions.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await db
      .update(networkConnection)
      .set({ lastSyncAt: now(), lastError: message.slice(0, 500) })
      .where(eq(networkConnection.id, 1));
    throw error;
  }
}

/** The owner approves or rejects a network application; the next sync tells the network. */
/**
 * The owner approves or rejects a network application; the next sync tells the network. When
 * the partner already shared their details for another program here, approval creates the
 * membership right away. Returns the ids of partners created.
 */
export async function decideNetworkApplication(
  db: Database,
  input: { id: string; decision: "approved" | "rejected"; actorUserId: string },
  now = new Date(),
  account: StripeAccount | null = null,
): Promise<{ created: string[] }> {
  if (input.decision === "approved") {
    const [target] = await db
      .select({ status: programs.status, endsAt: programs.endsAt })
      .from(networkApplications)
      .innerJoin(programs, eq(programs.id, networkApplications.programId))
      .where(eq(networkApplications.id, input.id));
    if (target && !isProgramOpen(target, now)) {
      throw new ServiceError("program_closed", "This program has ended. Restore it first.");
    }
  }
  const updated = await db
    .update(networkApplications)
    .set({ status: input.decision, decidedAt: now, decidedByUserId: input.actorUserId })
    .where(and(eq(networkApplications.id, input.id), eq(networkApplications.status, "pending")))
    .returning({ profileId: networkApplications.profileId });
  const application = updated[0];
  if (!application) throw notFound("Pending application");
  await recordAudit(db, {
    type: `network_application.${input.decision}`,
    actorUserId: input.actorUserId,
    subjectType: "network_application",
    subjectId: input.id,
  });
  if (input.decision !== "approved") return { created: [] };
  const [known] = await db
    .select({ email: partners.email, name: partners.name })
    .from(partners)
    .where(eq(partners.networkProfileId, application.profileId))
    .limit(1);
  if (!known) return { created: [] };
  return {
    created: await linkApprovedApplications(db, account, {
      profileId: application.profileId,
      email: known.email,
      name: known.name,
      now,
    }),
  };
}

/**
 * Turns every approved, not yet linked network application of a profile into a membership
 * (one partner row per program), reusing a membership the same email already has in that
 * program. Returns the ids of partners created.
 */
async function linkApprovedApplications(
  db: Database,
  account: StripeAccount | null,
  input: { profileId: string; email: string; name: string; now: Date },
): Promise<string[]> {
  const approved = await db
    .select()
    .from(networkApplications)
    .where(
      and(
        eq(networkApplications.profileId, input.profileId),
        eq(networkApplications.status, "approved"),
        isNull(networkApplications.partnerId),
      ),
    )
    .orderBy(asc(networkApplications.decidedAt));
  const created: string[] = [];
  for (const application of approved) {
    const [existing] = await db
      .select({ id: partners.id })
      .from(partners)
      .where(
        and(
          eq(partners.programId, application.programId),
          sql`(${partners.networkProfileId} = ${input.profileId} or lower(${partners.email}) = ${input.email})`,
        ),
      );
    let partnerId = existing?.id;
    if (partnerId) {
      await db
        .update(partners)
        .set({ networkProfileId: input.profileId })
        .where(and(eq(partners.id, partnerId), isNull(partners.networkProfileId)));
    } else {
      // Left unlinked if the program closed after approval; sharing again after a restore links it.
      const [program] = await db
        .select({ status: programs.status, endsAt: programs.endsAt })
        .from(programs)
        .where(eq(programs.id, application.programId));
      if (!program || !isProgramOpen(program, input.now)) continue;
      partnerId = await createPartner(
        db,
        account,
        {
          name: input.name,
          email: input.email,
          programId: application.programId,
          externalId: null,
          approve: true,
        },
        application.decidedByUserId,
        input.now,
      );
      await db
        .update(partners)
        .set({ networkProfileId: input.profileId, applicationNote: application.note })
        .where(eq(partners.id, partnerId));
      created.push(partnerId);
    }
    await db
      .update(networkApplications)
      .set({ partnerId })
      .where(eq(networkApplications.id, application.id));
  }
  return created;
}

/** Rotates to NETWORK_PRIVATE_KEY, signing the change with NETWORK_PREVIOUS_PRIVATE_KEY. */
export async function rotateNetworkKey(
  db: Database,
  config: NetworkConfig | null,
  actorUserId: string,
  deps: NetworkDeps = {},
) {
  const connection = await getConnection(db);
  if (!config || connection?.status !== "connected") throw notFound("Network connection");
  const publicKey = await publicKeyFromPrivateKey(config.privateKey);
  if (connection.publicKey === publicKey) {
    throw new ServiceError("already_current", "NETWORK_PRIVATE_KEY is already registered");
  }
  const oldKey = await signingKey(config, connection.publicKey);
  try {
    await clientFor(config, deps, connection.instanceId, oldKey).rotateKey({ publicKey });
  } catch (error) {
    if (error instanceof ProtocolError) throw new ServiceError(error.code, error.message);
    throw error;
  }
  await db.update(networkConnection).set({ publicKey }).where(eq(networkConnection.id, 1));
  await recordAudit(db, { type: "network.key_rotated", actorUserId });
}

export async function listNetworkApplications(db: Database) {
  return db
    .select({
      application: networkApplications,
      programName: programs.name,
    })
    .from(networkApplications)
    .innerJoin(programs, eq(programs.id, networkApplications.programId))
    .orderBy(asc(networkApplications.status), asc(networkApplications.appliedAt))
    .limit(200);
}

// --- Daily report ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
const dayKey = (date: Date) => date.toISOString().slice(0, 10);

/** Counts for one UTC day, plus lifetime counts for partners who shared their profile. */
export async function buildReport(
  db: Database,
  instanceId: string,
  periodStart: Date,
): Promise<AggregateReport> {
  const periodEnd = new Date(periodStart.getTime() + DAY_MS);
  const inPeriod = (column: AnyPgColumn) => and(gte(column, periodStart), lt(column, periodEnd));

  const [clickCount] = await db
    .select({ n: count() })
    .from(clicks)
    .where(and(inPeriod(clicks.createdAt), eq(clicks.isBot, false)));
  const [referralCount] = await db
    .select({ n: count() })
    .from(referrals)
    .where(inPeriod(referrals.createdAt));
  const active = await db.execute<{ n: number }>(sql`
    select count(distinct partner_id)::int as n from (
      select partner_id from ${clicks} where ${clicks.createdAt} >= ${periodStart} and ${clicks.createdAt} < ${periodEnd} and not ${clicks.isBot}
      union select partner_id from ${referrals} where ${referrals.createdAt} >= ${periodStart} and ${referrals.createdAt} < ${periodEnd}
    ) p`);
  const earned = await db
    .select({ currency: commissionEntries.currency, total: sum(commissionEntries.amount) })
    .from(commissionEntries)
    .where(and(eq(commissionEntries.kind, "earning"), inPeriod(commissionEntries.createdAt)))
    .groupBy(commissionEntries.currency);
  const paid = await db
    .select({ currency: commissionEntries.currency, total: sum(commissionEntries.amount) })
    .from(commissionEntries)
    .where(and(isNotNull(commissionEntries.paidAt), inPeriod(commissionEntries.paidAt)))
    .groupBy(commissionEntries.currency);
  const currencies = [...new Set([...earned, ...paid].map((row) => row.currency))].toSorted();
  const amount = (rows: typeof earned, currency: string) =>
    Math.max(0, Number(rows.find((row) => row.currency === currency)?.total ?? 0));

  // Lifetime counts (no amounts) for partners linked to a network profile.
  const linked = await db
    .select({ id: partners.id, profileId: partners.networkProfileId })
    .from(partners)
    .where(isNotNull(partners.networkProfileId));
  const partnerStats: AggregateReport["partners"] = [];
  for (const partner of linked) {
    const [refs] = await db
      .select({
        total: count(),
        active: count(sql`case when ${referrals.subscriptionEndedAt} is null then 1 end`),
      })
      .from(referrals)
      .where(eq(referrals.partnerId, partner.id));
    const [entries] = await db
      .select({
        approved: count(
          sql`case when ${commissionEntries.state} in ('approved', 'paid') then 1 end`,
        ),
        voided: count(sql`case when ${commissionEntries.state} = 'void' then 1 end`),
      })
      .from(commissionEntries)
      .where(
        and(eq(commissionEntries.partnerId, partner.id), eq(commissionEntries.kind, "earning")),
      );
    // A partner in several programs reports once, with the programs added up.
    const profileId = partner.profileId ?? "";
    const current = partnerStats.find((row) => row.profileId === profileId);
    const row = current ?? {
      profileId,
      referrals: 0,
      activeCustomers: 0,
      approvedCommissions: 0,
      voidedCommissions: 0,
    };
    row.referrals += refs?.total ?? 0;
    row.activeCustomers += refs?.active ?? 0;
    row.approvedCommissions += entries?.approved ?? 0;
    row.voidedCommissions += entries?.voided ?? 0;
    if (!current) partnerStats.push(row);
  }

  return {
    instanceId,
    periodStart: periodStart.toISOString(),
    periodEnd: periodEnd.toISOString(),
    clicks: clickCount?.n ?? 0,
    referrals: referralCount?.n ?? 0,
    activePartners: active.rows[0]?.n ?? 0,
    commissions: currencies.map((currency) => ({
      currency,
      earned: amount(earned, currency),
      paid: amount(paid, currency),
    })),
    partners: partnerStats,
  };
}

/** Sends reports for finished UTC days not sent yet (at most the last 7). */
export async function reportToNetwork(
  db: Database,
  config: NetworkConfig | null,
  deps: NetworkDeps = {},
) {
  const connection = await getConnection(db);
  if (!config || connection?.status !== "connected") return { sent: 0 };
  const now = (deps.now ?? (() => new Date()))();
  const today = new Date(`${dayKey(now)}T00:00:00.000Z`);
  let day = new Date(today.getTime() - 7 * DAY_MS);
  if (connection.lastReportDay) {
    const next = new Date(new Date(`${connection.lastReportDay}T00:00:00.000Z`).getTime() + DAY_MS);
    if (next > day) day = next;
  } else {
    day = new Date(today.getTime() - DAY_MS);
  }
  const client = clientFor(
    config,
    deps,
    connection.instanceId,
    await signingKey(config, connection.publicKey),
  );
  let sent = 0;
  for (; day < today; day = new Date(day.getTime() + DAY_MS)) {
    const report = await buildReport(db, connection.instanceId, day);
    // Stable idempotency key per day, so a retried send is not counted twice.
    await client.report(report, `report-${connection.instanceId}-${dayKey(day)}`).catch((error) => {
      if (error instanceof ProtocolError && error.code === "replayed") return;
      throw error;
    });
    await db
      .update(networkConnection)
      .set({ lastReportDay: dayKey(day) })
      .where(eq(networkConnection.id, 1));
    sent++;
  }
  return { sent };
}

// --- Consent: partner shares email and name ---------------------------------------------------

export const CONSENT_STATE_COOKIE = "br_network_state";
export const CONSENT_CALLBACK_PATH = "/api/network/consent";

/** Where to send the partner's browser to ask for consent; the state goes into a cookie. */
export async function consentRedirect(db: Database, config: NetworkConfig | null) {
  const connection = await getConnection(db);
  if (!config || connection?.status !== "connected") throw notFound("Network connection");
  const state = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
  const url = new URL(PATHS.consent, config.networkUrl);
  url.searchParams.set("instance", connection.instanceId);
  url.searchParams.set("state", state);
  url.searchParams.set("returnUrl", new URL(CONSENT_CALLBACK_PATH, config.appUrl).toString());
  return { url: url.toString(), state };
}

let wellKnownCache: { networkUrl: string; key: Key; fetchedAt: number } | undefined;

async function networkPublicKey(config: NetworkConfig, deps: NetworkDeps): Promise<Key> {
  const now = Date.now();
  if (
    wellKnownCache?.networkUrl === config.networkUrl &&
    now - wellKnownCache.fetchedAt < 60 * 60 * 1000
  ) {
    return wellKnownCache.key;
  }
  const wellKnown = await fetchWellKnown(config.networkUrl, deps.fetch);
  const key = await importPublicKey(wellKnown.publicKey);
  wellKnownCache = { networkUrl: config.networkUrl, key, fetchedAt: now };
  return key;
}

/**
 * Verifies the network's signed assertion and turns an approved application into a partner
 * (approved, with the shared email). Returns the email so the partner can sign in.
 */
export async function completeConsent(
  db: Database,
  account: StripeAccount | null,
  config: NetworkConfig | null,
  input: { assertion: string; state: string | undefined },
  deps: NetworkDeps = {},
) {
  const connection = await getConnection(db);
  if (!config || connection?.status !== "connected") throw notFound("Network connection");
  const payload = await verifyToken(await networkPublicKey(config, deps), input.assertion);
  const parsed = consentAssertionSchema.safeParse(payload);
  if (!parsed.success) throw new ServiceError("bad_assertion", "The network's answer is invalid");
  const assertion = parsed.data;
  const now = (deps.now ?? (() => new Date()))();
  if (!input.state || assertion.state !== input.state) {
    throw new ServiceError("bad_state", "This link was started in another browser; try again");
  }
  if (assertion.exp * 1000 < now.getTime()) {
    throw new ServiceError("expired", "The confirmation expired; try again");
  }
  if (assertion.instanceId !== connection.instanceId) {
    throw new ServiceError("bad_assertion", "The confirmation is for another program");
  }

  const [approved] = await db
    .select({ id: networkApplications.id })
    .from(networkApplications)
    .where(
      and(
        eq(networkApplications.profileId, assertion.profileId),
        eq(networkApplications.status, "approved"),
      ),
    )
    .limit(1);
  if (!approved) {
    throw new ServiceError("not_approved", "Your application has not been approved yet");
  }

  const email = assertion.email.toLowerCase();
  const created = await linkApprovedApplications(db, account, {
    profileId: assertion.profileId,
    email,
    name: assertion.displayName,
    now,
  });
  const memberships = await db
    .select({ id: partners.id, programId: partners.programId })
    .from(partners)
    .where(eq(partners.networkProfileId, assertion.profileId))
    .orderBy(asc(partners.createdAt));
  await recordAudit(db, {
    type: "network.partner_linked",
    subjectType: "network_profile",
    subjectId: assertion.profileId,
    data: { consentId: assertion.consentId, partners: memberships.map((row) => row.id) },
  });
  return { email, created, programId: memberships[0]?.programId ?? null };
}
