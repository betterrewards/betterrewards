import {
  createId,
  disposableDomainMatch,
  emailDomain,
  landingPageWithoutQuery,
  PAID_SEARCH_MIN_CLICKS_IN_MONTH,
  PAID_SEARCH_SQL_PATTERN,
  PAID_SEARCH_SQL_PATTERNS,
  riskMonthWindow,
  SELF_REFERRAL_MIN_IN_MONTH,
} from "@betterrewards/core";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { PromotionCodeIssuer } from "../billing/promotion-codes";
import type { SecretList } from "../crypto";
import type { Database, Executor } from "../db/index";
import { lockKey } from "../db/lock";
import {
  auditEvents,
  clicks,
  partners,
  programs,
  riskFlags,
  users,
  type RiskEvidence,
  type RiskFlagKind,
} from "../db/schema/index";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";
import { forEachPayeeComparison } from "./payees";
import { setPartnerStatus } from "./partners";
import { enqueueChatSummary, enqueueWebhookEvents } from "./webhooks";

// Risk hints: evidence for a person to look at before paying or approving.
// Nothing here blocks, suspends (except the staff action below, which is the owner's choice) or
// moves money, and payout details never appear in a flag, an event, an audit record or a log.

/**
 * The disposable-domain list, imported only when a sweep runs (see data/disposable-domains.txt):
 * the dynamic import keeps the ~170 kB list out of every bundle that serves pages and out of
 * the Worker's start-up, and importing this module never touches it.
 */
async function loadDisposableDomains(): Promise<ReadonlySet<string>> {
  const loaded: { default: string } = await import("./data/disposable-domains.txt?raw");
  const text = loaded.default;
  return new Set(
    text
      .split(/\r?\n/)
      .map((line) => line.trim().toLowerCase())
      .filter((line) => line.length > 0 && !line.startsWith("#")),
  );
}

const SWEEP_LOCK_KEY = "betterrewards:risk-sweep";
const FLAG_INSERT_BATCH = 500;
const QUERY_CHUNK = 500;
/** A sweep with more new hints than this sends chat channels one summary. */
const CHAT_SUMMARY_ABOVE = 5;
/**
 * Accounts named per account when many share one payout destination (an agency). Every pair would
 * grow with the square of the group; a few links are enough to look into it.
 */
const MAX_SHARED_ACCOUNTS = 5;
const MAX_SHARED_PARTNERS = 20;
/** Rows on the risk page; dismissing some brings up the next. */
export const RISK_PAGE_LIMIT = 100;

// ---------------------------------------------------------------------------------------------
// Evidence, checked with zod when read (one shape per kind).

const monthKeySchema = z.string().regex(/^\d{4}-\d{2}$/);

export function parseRiskEvidence(kind: string, value: unknown): RiskEvidence | null {
  switch (kind) {
    case "shared_payout": {
      const parsed = z.object({ partnerIds: z.array(z.string().min(1)).max(100) }).safeParse(value);
      return parsed.success ? parsed.data : null;
    }
    case "disposable_email": {
      const parsed = z
        .object({ domain: z.string().min(1), matchedDomain: z.string().min(1) })
        .safeParse(value);
      return parsed.success ? parsed.data : null;
    }
    case "paid_search": {
      const parsed = z
        .object({
          month: monthKeySchema,
          clicks: z.number().int().positive(),
          parameters: z
            .array(z.enum(["gclid", "gbraid", "wbraid", "msclkid", "utm_medium"]))
            .max(5),
          landingPage: z.string().nullable(),
        })
        .safeParse(value);
      return parsed.success ? parsed.data : null;
    }
    case "self_referral": {
      const parsed = z
        .object({ month: monthKeySchema, count: z.number().int().positive() })
        .safeParse(value);
      return parsed.success ? parsed.data : null;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Reading. Flags are staff-only: portal and Admin API results never include them.

export type RiskFlagListItem = {
  id: string;
  partnerId: string;
  partnerName: string;
  partnerStatus: string;
  programId: string;
  programName: string;
  kind: RiskFlagKind;
  status: string;
  evidence: RiskEvidence | null;
  /** For a shared payout: the other account's partners, by name, for linking. */
  sharedWith: { id: string; name: string }[];
  firstSeenAt: Date;
  lastSeenAt: Date;
  resolvedAt: Date | null;
  note: string | null;
};

type RiskFlagFilter = { view?: "open" | "all"; partnerId?: string };

async function queryRiskFlags(db: Executor, filter: RiskFlagFilter): Promise<RiskFlagListItem[]> {
  const rows = await db
    .select({
      id: riskFlags.id,
      partnerId: riskFlags.partnerId,
      partnerName: partners.name,
      partnerStatus: partners.status,
      programId: partners.programId,
      programName: programs.name,
      kind: riskFlags.kind,
      status: riskFlags.status,
      evidence: riskFlags.evidence,
      firstSeenAt: riskFlags.firstSeenAt,
      lastSeenAt: riskFlags.lastSeenAt,
      resolvedAt: riskFlags.resolvedAt,
      note: riskFlags.note,
    })
    .from(riskFlags)
    .innerJoin(partners, eq(partners.id, riskFlags.partnerId))
    .innerJoin(programs, eq(programs.id, partners.programId))
    .where(
      and(
        filter.view === "open" ? eq(riskFlags.status, "open") : undefined,
        filter.partnerId ? eq(riskFlags.partnerId, filter.partnerId) : undefined,
      ),
    )
    .orderBy(desc(riskFlags.lastSeenAt), desc(riskFlags.firstSeenAt), desc(riskFlags.id))
    .limit(RISK_PAGE_LIMIT);

  const parsed = rows.map((row) => ({
    row,
    evidence: parseRiskEvidence(row.kind, row.evidence),
  }));
  const sharedIds = [
    ...new Set(
      parsed.flatMap(({ evidence }) =>
        evidence && "partnerIds" in evidence ? evidence.partnerIds : [],
      ),
    ),
  ];
  const names = new Map<string, string>();
  for (let i = 0; i < sharedIds.length; i += QUERY_CHUNK) {
    const chunk = sharedIds.slice(i, i + QUERY_CHUNK);
    if (chunk.length === 0) continue;
    const found = await db
      .select({ id: partners.id, name: partners.name })
      .from(partners)
      .where(inArray(partners.id, chunk));
    for (const partner of found) names.set(partner.id, partner.name);
  }
  return parsed.map(({ row, evidence }) => ({
    id: row.id,
    partnerId: row.partnerId,
    partnerName: row.partnerName,
    partnerStatus: row.partnerStatus,
    programId: row.programId,
    programName: row.programName,
    kind: row.kind,
    status: row.status,
    evidence,
    sharedWith:
      evidence && "partnerIds" in evidence
        ? evidence.partnerIds.map((id) => ({ id, name: names.get(id) ?? id }))
        : [],
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    resolvedAt: row.resolvedAt,
    note: row.note,
  }));
}

/** The risk page's hints, the latest first. */
export function listRiskFlags(
  db: Database,
  filter: RiskFlagFilter = {},
): Promise<RiskFlagListItem[]> {
  return queryRiskFlags(db, filter);
}

/** A partner's open hints, for the partner page (staff only). */
export function listOpenRiskFlagsForPartner(
  db: Database,
  partnerId: string,
): Promise<RiskFlagListItem[]> {
  return queryRiskFlags(db, { view: "open", partnerId });
}

/** How many hints are open (the partners tab badge). */
export function countOpenRiskFlags(db: Database): Promise<number> {
  return db.$count(riskFlags, eq(riskFlags.status, "open"));
}

/** The subset of the given partners with at least one open hint (the payouts page label). */
export async function partnersWithOpenRiskFlags(
  db: Database,
  partnerIds: readonly string[],
): Promise<Set<string>> {
  const found = new Set<string>();
  const ids = [...new Set(partnerIds)];
  for (let i = 0; i < ids.length; i += QUERY_CHUNK) {
    const chunk = ids.slice(i, i + QUERY_CHUNK);
    if (chunk.length === 0) continue;
    const rows = await db
      .select({ partnerId: riskFlags.partnerId })
      .from(riskFlags)
      .where(and(eq(riskFlags.status, "open"), inArray(riskFlags.partnerId, chunk)));
    for (const row of rows) found.add(row.partnerId);
  }
  return found;
}

// ---------------------------------------------------------------------------------------------
// Staff actions: dismiss, or confirm by suspending the partner.

const NOTE_MAX_LENGTH = 500;

/** Dismisses an open hint, with an optional team note. The note stays on the flag, never in audit. */
export async function dismissRiskFlag(
  db: Database,
  flagId: string,
  actorUserId: string,
  note: string | null,
  now = new Date(),
): Promise<void> {
  const cleanNote = note?.trim() ?? "";
  if (cleanNote.length > NOTE_MAX_LENGTH) {
    throw new ServiceError("invalid_note", "The note is too long", 400);
  }
  await db.transaction(async (tx) => {
    const [flag] = await tx.select().from(riskFlags).where(eq(riskFlags.id, flagId)).for("update");
    if (!flag) throw notFound("Risk hint");
    if (flag.status !== "open") {
      throw new ServiceError("invalid_state", "This hint is no longer open", 409);
    }
    await tx
      .update(riskFlags)
      .set({
        status: "dismissed",
        resolvedAt: now,
        resolvedBy: actorUserId,
        note: cleanNote || null,
      })
      .where(eq(riskFlags.id, flagId));
    await recordAudit(tx, {
      type: "risk_flag.dismissed",
      actorUserId,
      subjectType: "risk_flag",
      subjectId: flagId,
      data: { partnerId: flag.partnerId, kind: flag.kind },
    });
  });
}

/**
 * Confirms an open hint by suspending its partner through the existing service. The hint changes in
 * the service's own transaction: both or neither. Someone suspended meanwhile only gets the hint
 * confirmed. Pending, rejected and departed partners are decided on the partner page: suspending
 * a rejected one would make them a member again.
 */
export async function confirmRiskFlagBySuspendingPartner(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  flagId: string,
  actorUserId: string,
  now = new Date(),
): Promise<void> {
  const [found] = await db
    .select({ partnerId: partners.id, status: partners.status, leftAt: partners.leftAt })
    .from(riskFlags)
    .innerJoin(partners, eq(partners.id, riskFlags.partnerId))
    .where(eq(riskFlags.id, flagId));
  if (!found) throw notFound("Risk hint");
  if (found.leftAt || (found.status !== "approved" && found.status !== "suspended")) {
    throw new ServiceError(
      "partner_not_active",
      "Only an approved partner can be suspended. Decide on the partner page instead.",
      400,
    );
  }
  const confirm = async (tx: Executor) => {
    const [flag] = await tx
      .update(riskFlags)
      .set({ status: "confirmed", resolvedAt: now, resolvedBy: actorUserId })
      .where(and(eq(riskFlags.id, flagId), eq(riskFlags.status, "open")))
      .returning({ kind: riskFlags.kind });
    if (!flag) throw new ServiceError("invalid_state", "This hint is no longer open", 409);
    await recordAudit(tx, {
      type: "risk_flag.confirmed",
      actorUserId,
      subjectType: "risk_flag",
      subjectId: flagId,
      data: { partnerId: found.partnerId, kind: flag.kind },
    });
  };
  if (found.status === "suspended") {
    await db.transaction(confirm);
    return;
  }
  await setPartnerStatus(db, promotions, found.partnerId, "suspended", actorUserId, {
    now,
    inTransaction: confirm,
  });
}

/**
 * Deletes a deleted account's hints: its own partners' flags (the partner rows stay, so the
 * cascade cannot help) and other partners' shared-payout flags naming this account.
 */
export async function deleteRiskFlagsForAccount(
  db: Executor,
  input: { partnerIds: readonly string[]; userId: string },
): Promise<void> {
  if (input.partnerIds.length > 0) {
    await db.delete(riskFlags).where(inArray(riskFlags.partnerId, [...input.partnerIds]));
  }
  await db
    .delete(riskFlags)
    .where(and(eq(riskFlags.kind, "shared_payout"), eq(riskFlags.subject, input.userId)));
}

// ---------------------------------------------------------------------------------------------
// The sweep. One pass computes the findings, then one transaction writes them: new hints open,
// known hints only refresh their evidence and last-seen time, cleared hints reopen. Open
// shared-payout and disposable-email hints no longer found clear themselves — unless an account
// in the pair could not be read, in which case unknown is not "gone".

type Finding = { partnerId: string; kind: RiskFlagKind; subject: string; evidence: RiskEvidence };

export type RiskSweepResult = {
  skipped: boolean;
  created: number;
  reopened: number;
  cleared: number;
  eventsQueued: number;
};

const flagKey = (partnerId: string, kind: string, subject: string) =>
  [partnerId, kind, subject].join(String.fromCharCode(0));

/** Keeps what staff recorded on a hint, unless it was cleared and now opens again. */
const unlessCleared = (column: AnyPgColumn) =>
  sql`case when ${riskFlags.status} = 'cleared' then null else ${column} end`;

type FlagEvent = { flagId: string; partnerId: string; programId: string; kind: string };

/**
 * One `partner.flagged` per new or reopened hint. When a sweep finds more than five, chat channels
 * get one summary message instead; signed webhooks always get each event.
 */
async function enqueueFlagEvents(
  tx: Executor,
  events: readonly FlagEvent[],
  now: Date,
): Promise<number> {
  if (events.length === 0) return 0;
  const summarize = events.length > CHAT_SUMMARY_ABOVE;
  const queued = await enqueueWebhookEvents(
    tx,
    events.map((event) => ({
      type: "partner.flagged",
      data: {
        flag_id: event.flagId,
        partner_id: event.partnerId,
        program_id: event.programId,
        kind: event.kind,
      },
      now,
    })),
    { webhooksOnly: summarize },
  );
  if (!summarize) return queued;
  return (
    queued +
    (await enqueueChatSummary(tx, {
      subscribedTo: "partner.flagged",
      type: "partner.flagged_summary",
      data: { count: events.length },
      now,
    }))
  );
}

export async function sweepRiskFlags(input: {
  db: Database;
  authSecret: SecretList;
  now: Date;
}): Promise<RiskSweepResult> {
  const { db, now } = input;
  return db.transaction(async (tx) => {
    const [locked] = await tx
      .execute<{ locked: boolean }>(
        sql`select pg_try_advisory_xact_lock(${lockKey(SWEEP_LOCK_KEY)}) as locked`,
      )
      .then((result) => result.rows);
    if (!locked?.locked) {
      return { skipped: true, created: 0, reopened: 0, cleared: 0, eventsQueued: 0 };
    }

    const window = riskMonthWindow(now);
    // Checked partners: not rejected, not departed. Pending applications are checked too,
    // since the hint helps the decision. Deleted accounts' rows are rejected and departed.
    const eligible = await tx
      .select({
        id: partners.id,
        programId: partners.programId,
        userId: partners.userId,
        email: partners.email,
        accountEmail: users.email,
      })
      .from(partners)
      .leftJoin(users, eq(users.id, partners.userId))
      .where(and(isNull(partners.leftAt), ne(partners.status, "rejected")))
      .orderBy(asc(partners.id));
    const programByPartner = new Map(eligible.map((partner) => [partner.id, partner.programId]));
    const userByPartner = new Map(eligible.map((partner) => [partner.id, partner.userId] as const));

    const findings = new Map<string, Finding>();
    const addFinding = (finding: Finding) => {
      findings.set(flagKey(finding.partnerId, finding.kind, finding.subject), finding);
    };

    // One-time email domains, from the partner address and the account address.
    const blocklist = await loadDisposableDomains();
    for (const partner of eligible) {
      const matchedDomains = new Map<string, string>();
      for (const value of [partner.email, partner.accountEmail]) {
        const domain = emailDomain(value);
        const matched = domain ? disposableDomainMatch(domain, blocklist) : null;
        if (matched && !matchedDomains.has(matched)) matchedDomains.set(matched, domain ?? matched);
      }
      for (const [matchedDomain, domain] of matchedDomains) {
        addFinding({
          partnerId: partner.id,
          kind: "disposable_email",
          subject: matchedDomain,
          evidence: { domain, matchedDomain },
        });
      }
    }

    // Shared payout details: compare accounts (users), never values stored anywhere.
    const partnersByUser = new Map<string, string[]>();
    for (const partner of eligible) {
      if (!partner.userId) continue;
      const list = partnersByUser.get(partner.userId) ?? [];
      list.push(partner.id);
      partnersByUser.set(partner.userId, list);
    }
    const usersByKey = new Map<string, Set<string>>();
    const undecryptableUsers = new Set<string>();
    await forEachPayeeComparison(tx, input.authSecret, (portion) => {
      for (const entry of portion) {
        if (!partnersByUser.has(entry.userId)) continue;
        if (entry.undecryptable) undecryptableUsers.add(entry.userId);
        if (!entry.comparison) continue;
        const usersForKey = usersByKey.get(entry.comparison.key) ?? new Set<string>();
        usersForKey.add(entry.userId);
        usersByKey.set(entry.comparison.key, usersForKey);
      }
    });
    for (const usersForKey of usersByKey.values()) {
      if (usersForKey.size < 2) continue;
      // Sorted, so the same few accounts are named on every sweep.
      const named = [...usersForKey].toSorted().slice(0, MAX_SHARED_ACCOUNTS + 1);
      for (const userId of usersForKey) {
        const others = named.filter((id) => id !== userId).slice(0, MAX_SHARED_ACCOUNTS);
        for (const otherUserId of others) {
          const otherPartnerIds = (partnersByUser.get(otherUserId) ?? [])
            .toSorted()
            .slice(0, MAX_SHARED_PARTNERS);
          for (const partnerId of partnersByUser.get(userId) ?? []) {
            addFinding({
              partnerId,
              kind: "shared_payout",
              subject: otherUserId,
              evidence: { partnerIds: otherPartnerIds },
            });
          }
        }
      }
    }

    // Paid-search clicks this month and last, counted in SQL over the created-at index range.
    const paidRows = await tx
      .execute<{
        partner_id: string;
        month: string;
        clicks: number;
        has_gclid: boolean;
        has_gbraid: boolean;
        has_wbraid: boolean;
        has_msclkid: boolean;
        has_utm_medium: boolean;
        landing_page: string | null;
      }>(sql`
        select p.id as partner_id,
          to_char(c.created_at at time zone 'UTC', 'YYYY-MM') as month,
          count(*)::int as clicks,
          coalesce(bool_or(c.landing_url ~* ${PAID_SEARCH_SQL_PATTERNS.gclid}), false) as has_gclid,
          coalesce(bool_or(c.landing_url ~* ${PAID_SEARCH_SQL_PATTERNS.gbraid}), false) as has_gbraid,
          coalesce(bool_or(c.landing_url ~* ${PAID_SEARCH_SQL_PATTERNS.wbraid}), false) as has_wbraid,
          coalesce(bool_or(c.landing_url ~* ${PAID_SEARCH_SQL_PATTERNS.msclkid}), false) as has_msclkid,
          coalesce(bool_or(c.landing_url ~* ${PAID_SEARCH_SQL_PATTERNS.utm_medium}), false) as has_utm_medium,
          max(c.landing_url) as landing_page
        from ${clicks} c
        inner join ${partners} p on p.id = c.partner_id
        where c.created_at >= ${window.previousStart}
          and c.created_at < ${window.nextStart}
          and c.is_bot = false
          and c.landing_url is not null
          and c.landing_url ~* ${PAID_SEARCH_SQL_PATTERN}
          and p.left_at is null
          and p.status <> 'rejected'
        group by p.id, to_char(c.created_at at time zone 'UTC', 'YYYY-MM')
        having count(*) >= ${PAID_SEARCH_MIN_CLICKS_IN_MONTH}`)
      .then((result) => result.rows);
    for (const row of paidRows) {
      const parameters = [
        row.has_gclid ? "gclid" : null,
        row.has_gbraid ? "gbraid" : null,
        row.has_wbraid ? "wbraid" : null,
        row.has_msclkid ? "msclkid" : null,
        row.has_utm_medium ? "utm_medium" : null,
      ].filter((name): name is string => name !== null);
      addFinding({
        partnerId: row.partner_id,
        kind: "paid_search",
        subject: row.month,
        evidence: {
          month: row.month,
          clicks: row.clicks,
          parameters,
          landingPage: row.landing_page ? landingPageWithoutQuery(row.landing_page) : null,
        },
      });
    }

    // Blocked self-referrals in the same window, from the audit record the ledger already wrote.
    const selfReferralRows = await tx
      .execute<{ partner_id: string; month: string; count: number }>(sql`
        select a.subject_id as partner_id,
          to_char(a.created_at at time zone 'UTC', 'YYYY-MM') as month,
          count(*)::int as count
        from ${auditEvents} a
        inner join ${partners} p on p.id = a.subject_id
        where a.type = 'referral.self_blocked'
          and a.subject_type = 'partner'
          and a.created_at >= ${window.previousStart}
          and a.created_at < ${window.nextStart}
          and p.left_at is null
          and p.status <> 'rejected'
        group by a.subject_id, to_char(a.created_at at time zone 'UTC', 'YYYY-MM')
        having count(*) >= ${SELF_REFERRAL_MIN_IN_MONTH}`)
      .then((result) => result.rows);
    for (const row of selfReferralRows) {
      addFinding({
        partnerId: row.partner_id,
        kind: "self_referral",
        subject: row.month,
        evidence: { month: row.month, count: row.count },
      });
    }

    // Hints of partners who left or were rejected since: that decision is made, so they close.
    const settled = await tx
      .update(riskFlags)
      .set({ status: "cleared", resolvedAt: now, resolvedBy: null })
      .from(partners)
      .where(
        and(
          eq(partners.id, riskFlags.partnerId),
          eq(riskFlags.status, "open"),
          or(isNotNull(partners.leftAt), eq(partners.status, "rejected")),
        ),
      )
      .returning({ id: riskFlags.id });

    const known = await tx
      .select({
        id: riskFlags.id,
        partnerId: riskFlags.partnerId,
        kind: riskFlags.kind,
        subject: riskFlags.subject,
        status: riskFlags.status,
      })
      .from(riskFlags)
      .innerJoin(partners, eq(partners.id, riskFlags.partnerId))
      .where(and(isNull(partners.leftAt), ne(partners.status, "rejected")));
    const knownByKey = new Map(
      known.map((row) => [flagKey(row.partnerId, row.kind, row.subject), row]),
    );

    let created = 0;
    let reopened = 0;
    const events: FlagEvent[] = [];
    const rows: (typeof riskFlags.$inferInsert)[] = [];
    for (const [key, finding] of findings) {
      const existing = knownByKey.get(key);
      const id = existing?.id ?? createId("rsk");
      rows.push({ id, ...finding, status: "open", firstSeenAt: now, lastSeenAt: now });
      if (existing && existing.status !== "cleared") continue;
      if (existing) reopened++;
      else created++;
      const programId = programByPartner.get(finding.partnerId);
      if (programId) {
        events.push({ flagId: id, partnerId: finding.partnerId, programId, kind: finding.kind });
      }
    }
    // A known hint only gets fresh evidence and a last-seen time; what staff decided stays. The row
    // itself is asked, not the read above, so a dismissal in between is kept. Cleared ones reopen.
    for (let i = 0; i < rows.length; i += FLAG_INSERT_BATCH) {
      await tx
        .insert(riskFlags)
        .values(rows.slice(i, i + FLAG_INSERT_BATCH))
        .onConflictDoUpdate({
          target: [riskFlags.partnerId, riskFlags.kind, riskFlags.subject],
          set: {
            evidence: sql`excluded.evidence`,
            lastSeenAt: sql`excluded.last_seen_at`,
            status: sql`case when ${riskFlags.status} = 'cleared' then 'open' else ${riskFlags.status} end`,
            resolvedAt: unlessCleared(riskFlags.resolvedAt),
            resolvedBy: unlessCleared(riskFlags.resolvedBy),
            note: unlessCleared(riskFlags.note),
          },
        });
    }

    // Open shared-payout and disposable-email hints that are no longer found clear themselves;
    // monthly ones never do. A pair with an account that could not be read stays as it is.
    const unreadable = (row: { partnerId: string; subject: string }) => {
      const ownUserId = userByPartner.get(row.partnerId);
      return (
        (ownUserId ? undecryptableUsers.has(ownUserId) : false) ||
        undecryptableUsers.has(row.subject)
      );
    };
    const gone = known.filter(
      (row) =>
        row.status === "open" &&
        !findings.has(flagKey(row.partnerId, row.kind, row.subject)) &&
        (row.kind === "disposable_email" || (row.kind === "shared_payout" && !unreadable(row))),
    );
    let cleared = settled.length;
    for (let i = 0; i < gone.length; i += QUERY_CHUNK) {
      const ids = gone.slice(i, i + QUERY_CHUNK).map((row) => row.id);
      const changed = await tx
        .update(riskFlags)
        .set({ status: "cleared", resolvedAt: now, resolvedBy: null })
        .where(and(inArray(riskFlags.id, ids), eq(riskFlags.status, "open")))
        .returning({ id: riskFlags.id });
      cleared += changed.length;
    }

    const eventsQueued = await enqueueFlagEvents(tx, events, now);
    return { skipped: false, created, reopened, cleared, eventsQueued };
  });
}
