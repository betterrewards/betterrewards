import {
  createId,
  isProgramOpen,
  type CustomerTable,
  type PartnerTable,
} from "@betterrewards/core";
import { eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { PromotionCodeIssuer } from "../billing/promotion-codes";
import type { Database, Executor, Transaction } from "../db/index";
import { lockKey } from "../db/lock";
import {
  partnerGroups,
  partnerOverrides,
  partners,
  programs,
  promotionCodes,
  referralCodes,
  referrals,
  users,
} from "../db/schema/index";
import type { JobSender } from "../queue";
import { QUEUES, sendJobs } from "../queue";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";
import {
  importCustomerKey,
  planImport,
  type CustomerAction,
  type FilePlan,
  type ImportCustomerProvider,
  type ImportPlan,
  type ImportState,
  type MissingGroup,
  type PartnerAction,
  type StatePartner,
} from "./import-plan";
import { IMPORT_MAX_ROWS } from "./import-rows";
import { insertPartnerGroup, type PartnerGroupInput } from "./partner-groups";
import { rateColumns } from "./terms";
import { enqueueWebhookEvents } from "./webhooks";

// Importing partners and their customers from the old platform, in three steps: a source gives
// standard rows (`import-rows.ts`), `import-plan.ts` decides every row against a bulk-read
// snapshot of the current state, and this module reads that snapshot and writes the plan.
// Nothing here trusts a browser-computed preview: the rows are read and planned again on every
// call, and the import re-plans inside its transaction under an advisory lock before writing
// anything in batches. No file content is stored or logged; the audit record carries counts only.

/** Partners per promotion-code job: one job per partner would mean thousands of queue sends. */
export const PROMOTION_CODE_JOB_PARTNERS = 50;
const INSERT_CHUNK = 500;

export type ImportInput = {
  programId: string;
  /** The partners to import, the customers they brought, or both at once. */
  partners: PartnerTable | null;
  /** `provider`: which payment provider the customer ids belong to. */
  customers: { table: CustomerTable; provider: ImportCustomerProvider } | null;
  /** Providers connected on this instance (customers can only be imported for those). */
  connectedProviders: readonly string[];
  /** Rows allowed per table; a file's limit unless the source has its own. */
  maxRows?: number;
  now?: Date;
};

function validateImport(input: ImportInput): void {
  if (!input.partners && !input.customers) {
    throw new ServiceError("empty_import", "Choose a file to import", 400);
  }
  const maxRows = input.maxRows ?? IMPORT_MAX_ROWS;
  for (const [name, table] of [
    ["partners", input.partners],
    ["customers", input.customers?.table],
  ] as const) {
    if (table && table.rows.length + table.errors.length > maxRows) {
      throw new ServiceError("too_many_rows", `At most ${maxRows} ${name} in one import`, 400);
    }
  }
  if (input.customers && !input.connectedProviders.includes(input.customers.provider)) {
    throw new ServiceError(
      "provider_not_connected",
      "Connect the payment provider these customers belong to first",
      400,
    );
  }
}

/** Partners only join a program that is open; customers can be placed in a closed one. */
function assertOpenForPartners(input: ImportInput, state: ImportState, now: Date): void {
  if (input.partners && !isProgramOpen(state.program, now)) {
    throw new ServiceError("program_closed", "This program has ended. Restore it first.", 400);
  }
}

// ---------------------------------------------------------------------------------------------
// Reading the current state in bulk

type StateRead = { emails: string[]; customerKeys: string[] };

/** The emails and customer keys an import mentions, so the state read only fetches those. */
function stateReadFor({ partners: partnerTable, customers }: ImportInput): StateRead {
  const emails = new Set<string>();
  for (const { values } of partnerTable?.rows ?? []) {
    if (values.email) emails.add(values.email.toLowerCase());
  }
  const customerKeys = new Set<string>();
  for (const { values } of customers?.table.rows ?? []) {
    const key = customers && importCustomerKey(customers.provider, values.customerId ?? "");
    if (key) customerKeys.add(key);
  }
  return { emails: [...emails], customerKeys: [...customerKeys] };
}

/** One bulk snapshot of everything the plan decides against: a handful of queries, never per row. */
async function readImportState(
  db: Executor,
  programId: string,
  read: StateRead,
): Promise<ImportState> {
  const [programRows, programPartners, allReferralCodes, allPromotionCodes, requested, groups] =
    await Promise.all([
      db
        .select({
          status: programs.status,
          endsAt: programs.endsAt,
          couponId: programs.couponId,
        })
        .from(programs)
        .where(eq(programs.id, programId)),
      db
        .select({
          id: partners.id,
          programId: partners.programId,
          status: partners.status,
          leftAt: partners.leftAt,
          email: partners.email,
          externalId: partners.externalId,
          userId: partners.userId,
        })
        .from(partners)
        .where(eq(partners.programId, programId)),
      db
        .select({ code: referralCodes.code, partnerId: referralCodes.partnerId })
        .from(referralCodes),
      db
        .select({ code: promotionCodes.code, partnerId: promotionCodes.partnerId })
        .from(promotionCodes),
      db
        .select({ id: partners.id, requestedCode: partners.requestedCode })
        .from(partners)
        .where(isNotNull(partners.requestedCode)),
      db
        .select({ id: partnerGroups.id, name: partnerGroups.name })
        .from(partnerGroups)
        .where(eq(partnerGroups.programId, programId)),
    ]);
  const program = programRows[0];
  if (!program) throw notFound("Program");

  const partnersByEmail = new Map<string, StatePartner>();
  const externalIdOwner = new Map<string, string>();
  for (const partner of programPartners) {
    partnersByEmail.set(partner.email.toLowerCase(), {
      id: partner.id,
      programId: partner.programId,
      status: partner.status,
      leftAt: partner.leftAt,
      email: partner.email,
    });
    if (partner.externalId) externalIdOwner.set(partner.externalId, partner.id);
  }

  const referralCodeOwner = new Map<string, string>();
  const codesByPartner = new Map<string, string[]>();
  const programPartnerIds = new Set(programPartners.map((partner) => partner.id));
  for (const row of allReferralCodes) {
    const code = row.code.toLowerCase();
    referralCodeOwner.set(code, row.partnerId);
    if (programPartnerIds.has(row.partnerId)) {
      const list = codesByPartner.get(row.partnerId) ?? [];
      list.push(code);
      codesByPartner.set(row.partnerId, list);
    }
  }
  const promotionCodeOwner = new Map<string, string>(
    allPromotionCodes.map((row) => [row.code.toLowerCase(), row.partnerId]),
  );
  const requestedCodeOwner = new Map<string, string>(
    requested.flatMap((row) =>
      row.requestedCode ? [[row.requestedCode.toLowerCase(), row.id] as const] : [],
    ),
  );

  // The owners of codes in the file may sit in other programs; those partners are read too.
  const ownerIds = [
    ...new Set(
      [...referralCodeOwner.values(), ...promotionCodeOwner.values()].filter(
        (id) => !programPartnerIds.has(id),
      ),
    ),
  ];
  const otherPartners = ownerIds.length
    ? await db
        .select({
          id: partners.id,
          programId: partners.programId,
          status: partners.status,
          leftAt: partners.leftAt,
          email: partners.email,
        })
        .from(partners)
        .where(inArray(partners.id, ownerIds))
    : [];
  const partnersById = new Map<string, StatePartner>();
  for (const partner of [...programPartners, ...otherPartners]) {
    partnersById.set(partner.id, {
      id: partner.id,
      programId: partner.programId,
      status: partner.status,
      leftAt: partner.leftAt,
      email: partner.email,
    });
  }

  const [userRows, referralRows] = await Promise.all([
    read.emails.length
      ? db
          .select({ id: users.id, email: users.email })
          .from(users)
          .where(inArray(sql`lower(${users.email})`, read.emails))
      : Promise.resolve([] as { id: string; email: string }[]),
    read.customerKeys.length
      ? db
          .select({ customerKey: referrals.customerKey, partnerId: referrals.partnerId })
          .from(referrals)
          .where(inArray(referrals.customerKey, read.customerKeys))
      : Promise.resolve([] as { customerKey: string; partnerId: string }[]),
  ]);

  return {
    programId,
    program,
    partnersByEmail,
    partnersById,
    referralCodeOwner,
    promotionCodeOwner,
    requestedCodeOwner,
    codesByPartner,
    groupsByName: new Map(groups.map((group) => [group.name.toLowerCase(), group.id])),
    externalIdOwner,
    memberUserIds: new Set(programPartners.flatMap(({ userId }) => userId ?? [])),
    usersByEmail: new Map(userRows.map((user) => [user.email.toLowerCase(), user.id])),
    referralByCustomerKey: new Map(referralRows.map((row) => [row.customerKey, row.partnerId])),
  };
}

/** What the preview step shows: the plan against the current state, nothing written. */
export async function previewImport(db: Database, input: ImportInput): Promise<ImportPlan> {
  validateImport(input);
  const now = input.now ?? new Date();
  const state = await readImportState(db, input.programId, stateReadFor(input));
  assertOpenForPartners(input, state, now);
  return planImport({ ...input, newGroups: "any", state, now });
}

// ---------------------------------------------------------------------------------------------
// Writing the plan, in batches, inside one transaction

const importConflict = () =>
  new ServiceError(
    "import_conflict",
    "Partners or customers changed while the import was running, so nothing was imported. Run the import again.",
    409,
  );

async function insertInChunks<T>(
  values: T[],
  insert: (chunk: T[]) => Promise<number>,
): Promise<number> {
  let inserted = 0;
  for (let at = 0; at < values.length; at += INSERT_CHUNK) {
    inserted += await insert(values.slice(at, at + INSERT_CHUNK));
  }
  return inserted;
}

const actionsOf = <A extends { type: string }, T extends A["type"]>(
  plan: FilePlan<A>,
  type: T,
): Extract<A, { type: T }>[] =>
  plan.rows
    .map(({ action }) => action)
    .filter((action): action is Extract<A, { type: T }> => action.type === type);

/** A discount code people already use, to be linked to its partner (`discount-links.ts`). */
export type DiscountCodeLink = { partnerId: string; code: string };

type WriteContext = { programId: string; actorUserId: string; now: Date };

type WrittenPartners = {
  /** New partners' ids by email: customers of the same import are placed with them. */
  idByEmail: Map<string, string>;
  /** Partners created or given a new code. */
  changedIds: string[];
  discountCodes: DiscountCodeLink[];
};

/** Creates the groups new partners are in that the program lacks, with the terms given. */
async function writeGroups(
  tx: Transaction,
  missing: readonly MissingGroup[],
  newGroups: readonly PartnerGroupInput[],
  { programId, actorUserId }: WriteContext,
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const { name } of missing) {
    const key = name.toLowerCase();
    const terms = newGroups.find((group) => group.name.toLowerCase() === key);
    if (!terms) throw importConflict();
    ids.set(key, await insertPartnerGroup(tx, { ...terms, name, programId }, actorUserId));
  }
  return ids;
}

async function writePartners(
  tx: Transaction,
  plan: FilePlan<PartnerAction>,
  groupIds: ReadonlyMap<string, string>,
  { programId, now }: WriteContext,
): Promise<WrittenPartners> {
  const creates = actionsOf(plan, "create_partner").map((create) => ({
    ...create,
    id: createId("ptr"),
  }));
  const inserted = await insertInChunks(
    creates,
    async (chunk) =>
      (
        await tx
          .insert(partners)
          .values(
            chunk.map((create) => ({
              id: create.id,
              userId: create.userId,
              programId,
              status: "approved" as const,
              name: create.name,
              email: create.email,
              externalId: create.externalId,
              groupId:
                create.group && "newName" in create.group
                  ? (groupIds.get(create.group.newName) ?? null)
                  : (create.group?.id ?? null),
              statusChangedAt: now,
              createdAt: now,
              updatedAt: now,
            })),
          )
          .onConflictDoNothing()
          .returning({ id: partners.id })
      ).length,
  );
  if (inserted !== creates.length) throw importConflict();

  await insertInChunks(
    creates.flatMap(({ id, rate }) => (rate ? [{ partnerId: id, ...rateColumns(rate) }] : [])),
    async (chunk) => {
      await tx.insert(partnerOverrides).values(chunk);
      return chunk.length;
    },
  );

  const added = actionsOf(plan, "add_codes");
  const codeRows = [
    ...creates.map(({ id, codes }) => ({ partnerId: id, codes })),
    ...added,
  ].flatMap(({ partnerId, codes }) =>
    codes.map((code) => ({ id: createId("rfc"), partnerId, code, createdAt: now })),
  );
  const insertedCodes = await insertInChunks(
    codeRows,
    async (chunk) =>
      (
        await tx
          .insert(referralCodes)
          .values(chunk)
          .onConflictDoNothing()
          .returning({ id: referralCodes.id })
      ).length,
  );
  if (insertedCodes !== codeRows.length) throw importConflict();

  // The change notices createPartner emits per partner, in the same payload shape.
  const changedIds = [...creates.map(({ id }) => id), ...added.map(({ partnerId }) => partnerId)];
  await enqueueWebhookEvents(
    tx,
    changedIds.map((partnerId) => ({
      type: "partner.updated" as const,
      data: { partner_id: partnerId, program_id: programId },
      now,
    })),
  );
  return {
    idByEmail: new Map(creates.map(({ email, id }) => [email, id])),
    changedIds,
    discountCodes: [
      ...creates.map((create) => ({ ...create, partnerId: create.id })),
      ...added,
      ...actionsOf(plan, "unchanged_partner"),
    ].flatMap(({ partnerId, discountCodes }) => discountCodes.map((code) => ({ partnerId, code }))),
  };
}

/** Writes the customers; returns how many a payment had already placed with the same partner. */
async function writeCustomers(
  tx: Transaction,
  plan: FilePlan<CustomerAction>,
  newPartnerIds: ReadonlyMap<string, string>,
  { now }: WriteContext,
): Promise<number> {
  const creates = actionsOf(plan, "create_customer").map((create) => {
    const partnerId =
      "id" in create.partner ? create.partner.id : newPartnerIds.get(create.partner.newEmail);
    if (!partnerId) throw importConflict();
    return { ...create, partnerId };
  });
  const inserted = await insertInChunks(
    creates,
    async (chunk) =>
      (
        await tx
          .insert(referrals)
          .values(
            chunk.map((create) => ({
              id: createId("ref"),
              partnerId: create.partnerId,
              customerKey: create.customerKey,
              source: "manual" as const,
              earnedSince: create.firstPaymentAt,
              createdAt: create.firstPaymentAt ?? now,
              updatedAt: now,
            })),
          )
          .onConflictDoNothing({ target: [referrals.customerKey, referrals.tenantId] })
          .returning({ id: referrals.id })
      ).length,
  );
  if (inserted === creates.length) return 0;

  // A payment raced the import and created one of these referrals: reading back tells
  // unchanged (same partner) from moved (another partner, which rolls everything back).
  const rows = await tx
    .select({ customerKey: referrals.customerKey, partnerId: referrals.partnerId })
    .from(referrals)
    .where(
      inArray(
        referrals.customerKey,
        creates.map((create) => create.customerKey),
      ),
    );
  const ownerByKey = new Map(rows.map((row) => [row.customerKey, row.partnerId]));
  if (creates.some((create) => ownerByKey.get(create.customerKey) !== create.partnerId)) {
    throw importConflict();
  }
  return creates.length - inserted;
}

export type ImportResult = ImportPlan & {
  createdPartnerIds: string[];
  /** Partners created or given a new code. */
  changedPartnerIds: string[];
  /** Codes to link in the payment provider now that their partners exist. */
  discountCodes: DiscountCodeLink[];
};

export type ImportDeps = {
  jobs: JobSender | null;
  promotions: PromotionCodeIssuer | null;
  actorUserId: string;
  sendApprovalEmails?: boolean;
  /** Terms for groups the program does not have yet; a row in any other unknown group fails. */
  newGroups?: readonly PartnerGroupInput[];
};

/**
 * Runs the import: locks the program against another import, re-reads the state, re-plans, and
 * writes only rows the plan says will work — groups, then partners with their codes, then
 * customers — in batches, never a query per row. One `partner.updated` delivery per changed
 * partner (batched), no `partner.applied` (imported partners are approved, not applicants),
 * and one audit record per file with counts only. A conflict that slips past the plan rolls
 * the whole import back; running it again is safe. Promotion codes and approval emails are
 * queued after the commit.
 */
export async function runImport(
  db: Database,
  deps: ImportDeps,
  input: ImportInput,
): Promise<ImportResult> {
  validateImport(input);
  const newGroups = (deps.newGroups ?? []).map((group) => ({ ...group, name: group.name.trim() }));
  const context: WriteContext = {
    programId: input.programId,
    actorUserId: deps.actorUserId,
    now: input.now ?? new Date(),
  };

  const outcome = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${lockKey(`import:${input.programId}`)})`);
    const state = await readImportState(tx, input.programId, stateReadFor(input));
    assertOpenForPartners(input, state, context.now);
    const plan = planImport({
      ...input,
      newGroups: new Set(newGroups.map(({ name }) => name.toLowerCase())),
      state,
      now: context.now,
    });

    const groupIds = await writeGroups(tx, plan.missingGroups, newGroups, context);
    const written: WrittenPartners = plan.partners
      ? await writePartners(tx, plan.partners, groupIds, context)
      : { idByEmail: new Map(), changedIds: [], discountCodes: [] };
    if (plan.customers) {
      const raced = await writeCustomers(tx, plan.customers, written.idByEmail, context);
      plan.customers.counts.created -= raced;
      plan.customers.counts.unchanged += raced;
    }

    for (const kind of ["partners", "customers"] as const) {
      const counts = plan[kind]?.counts;
      if (!counts) continue;
      await recordAudit(tx, {
        type: `${kind}.imported`,
        actorUserId: deps.actorUserId,
        subjectType: "program",
        subjectId: input.programId,
        data: {
          kind,
          created: counts.created,
          unchanged: counts.unchanged,
          codesAdded: counts.codesAdded,
          errors: counts.errors,
        },
      });
    }
    return { plan, written, couponId: state.program.couponId };
  });

  const { plan, written } = outcome;
  const createdPartnerIds = [...written.idByEmail.values()];
  // After the commit only: promotion codes go through the queue (a request must not call the
  // payment provider 2,000 times), approval emails are opt-in.
  if (deps.jobs && outcome.couponId && deps.promotions) {
    // Whoever brings a discount code keeps that one instead of getting another.
    const bringTheirOwn = new Set(written.discountCodes.map(({ partnerId }) => partnerId));
    const due = written.changedIds.filter((id) => !bringTheirOwn.has(id));
    if (due.length > 0) await enqueuePromotionCodeJobs(deps.jobs, due);
  }
  if (deps.jobs && deps.sendApprovalEmails && createdPartnerIds.length > 0) {
    await sendJobs(
      deps.jobs,
      QUEUES.notification,
      createdPartnerIds.map((partnerId) => ({
        data: { type: "partner_approved", partnerId },
        singletonKey: `approved:${partnerId}`,
      })),
    );
  }

  return {
    ...plan,
    createdPartnerIds,
    changedPartnerIds: written.changedIds,
    discountCodes: written.discountCodes,
  };
}

/** Queues promotion-code jobs in portions of {@link PROMOTION_CODE_JOB_PARTNERS} partners. */
export async function enqueuePromotionCodeJobs(
  jobs: JobSender,
  partnerIds: readonly string[],
): Promise<number> {
  const ids = [...new Set(partnerIds)];
  const portions: { data: { partnerIds: string[] } }[] = [];
  for (let at = 0; at < ids.length; at += PROMOTION_CODE_JOB_PARTNERS) {
    portions.push({ data: { partnerIds: ids.slice(at, at + PROMOTION_CODE_JOB_PARTNERS) } });
  }
  await sendJobs(jobs, QUEUES.promotionCode, portions);
  return portions.length;
}
