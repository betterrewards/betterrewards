import { createId, resolveCommissionRule } from "@betterrewards/core";
import { and, asc, count, eq, inArray } from "drizzle-orm";
import { pgErrorCode, UNIQUE_VIOLATION } from "../db/errors";
import type { Database, Transaction } from "../db/index";
import { auditEvents, partnerGroups, partners, programs } from "../db/schema/index";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";
import { assertValidTermsInput, type OverrideInput } from "./partners";
import { durationColumns, overrideFromRow, programTermsFromRow, rateColumns } from "./terms";

// Partner groups: a named layer of commission terms inside one program. A partner belongs to
// at most one group; the composite foreign key (group_id, program_id) keeps them in-program,
// and deleting a group first moves its members out in the same transaction. Group names are
// the owner's labels only — nothing here is ever shown to a partner — and no change event is
// emitted: setting a partner's own terms does not emit one either.

export type PartnerGroupInput = OverrideInput & { name: string };

const duplicateName = () =>
  new ServiceError("duplicate", "A group with this name already exists in this program");

function termsColumns(input: OverrideInput) {
  return {
    ...(input.rate
      ? rateColumns(input.rate)
      : { rateType: null, rateBps: null, rateAmount: null, rateCurrency: null }),
    ...(input.duration
      ? durationColumns(input.duration)
      : { durationKind: null, durationMonths: null }),
    holdDays: input.holdDays,
  };
}

function cleanName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new ServiceError("invalid_name", "Give the group a name");
  return trimmed;
}

/** Every group with its program, its member count and the terms in force for its members. */
export async function listPartnerGroups(db: Database, programId?: string) {
  const rows = await db
    .select({
      group: partnerGroups,
      program: programs,
      members: count(partners.id),
    })
    .from(partnerGroups)
    .innerJoin(programs, eq(programs.id, partnerGroups.programId))
    .leftJoin(
      partners,
      and(eq(partners.groupId, partnerGroups.id), eq(partners.programId, partnerGroups.programId)),
    )
    .where(programId ? eq(partnerGroups.programId, programId) : undefined)
    .groupBy(partnerGroups.id, programs.id)
    .orderBy(asc(programs.createdAt), asc(partnerGroups.createdAt), asc(partnerGroups.id));
  return rows.map((row) => {
    const override = overrideFromRow(row.group ?? undefined);
    return {
      id: row.group.id,
      programId: row.group.programId,
      programName: row.program.name,
      name: row.group.name,
      memberCount: row.members,
      override,
      /** The group's terms over the program's: what a member with no own override earns on. */
      effective: resolveCommissionRule(programTermsFromRow(row.program, []), override),
      program: programTermsFromRow(row.program, []),
      createdAt: row.group.createdAt,
      updatedAt: row.group.updatedAt,
    };
  });
}

/** Adds a group inside the caller's transaction (an import creates its groups with its rows). */
export async function insertPartnerGroup(
  tx: Transaction,
  input: PartnerGroupInput & { programId: string },
  actorUserId: string,
): Promise<string> {
  assertValidTermsInput(input);
  const id = createId("grp");
  try {
    await tx.insert(partnerGroups).values({
      id,
      programId: input.programId,
      name: cleanName(input.name),
      ...termsColumns(input),
    });
  } catch (error) {
    if (pgErrorCode(error) === UNIQUE_VIOLATION) throw duplicateName();
    throw error;
  }
  await recordAudit(tx, {
    type: "partner_group.created",
    actorUserId,
    subjectType: "partner_group",
    subjectId: id,
    data: { programId: input.programId },
  });
  return id;
}

export async function createPartnerGroup(
  db: Database,
  input: PartnerGroupInput & { programId: string },
  actorUserId: string,
): Promise<string> {
  const [program] = await db
    .select({ id: programs.id })
    .from(programs)
    .where(eq(programs.id, input.programId));
  if (!program) throw notFound("Program");
  return db.transaction((tx) => insertPartnerGroup(tx, input, actorUserId));
}

export async function updatePartnerGroup(
  db: Database,
  groupId: string,
  input: PartnerGroupInput,
  actorUserId: string,
): Promise<void> {
  assertValidTermsInput(input);
  const name = cleanName(input.name);
  try {
    await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ programId: partnerGroups.programId })
        .from(partnerGroups)
        .where(eq(partnerGroups.id, groupId));
      if (!existing) throw notFound("Group");
      await tx
        .update(partnerGroups)
        .set({ name, ...termsColumns(input) })
        .where(eq(partnerGroups.id, groupId));
      await recordAudit(tx, {
        type: "partner_group.updated",
        actorUserId,
        subjectType: "partner_group",
        subjectId: groupId,
        data: { programId: existing.programId },
      });
    });
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    if (pgErrorCode(error) === UNIQUE_VIOLATION) throw duplicateName();
    throw error;
  }
}

/**
 * Deletes a group after moving its members out, in one transaction: they fall back to the
 * program's terms (keeping any override of their own), and commissions already recorded
 * stay as they are.
 */
export async function deletePartnerGroup(
  db: Database,
  groupId: string,
  actorUserId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    // Locked, so nobody is moved in between emptying the group and deleting it.
    const [existing] = await tx
      .select()
      .from(partnerGroups)
      .where(eq(partnerGroups.id, groupId))
      .for("update");
    if (!existing) throw notFound("Group");
    const moved = await tx
      .update(partners)
      .set({ groupId: null })
      .where(eq(partners.groupId, groupId))
      .returning({ id: partners.id });
    await tx.delete(partnerGroups).where(eq(partnerGroups.id, groupId));
    await recordAudit(tx, {
      type: "partner_group.deleted",
      actorUserId,
      subjectType: "partner_group",
      subjectId: groupId,
      data: { programId: existing.programId, members: moved.length },
    });
  });
}

export const MAX_PARTNERS_PER_MOVE = 500;

/**
 * Moves partners into a group (or out of all groups with `groupId: null`) in one transaction.
 * The whole request is refused when any partner does not exist or sits in another program,
 * or when the group belongs to another program; nobody moves then. One audit record per
 * partner, like setting a partner's override, written in a single insert.
 */
export async function movePartnersToGroup(
  db: Database,
  partnerIds: readonly string[],
  groupId: string | null,
  actorUserId: string,
): Promise<{ moved: number; programId: string | null }> {
  const ids = [...new Set(partnerIds)];
  if (ids.length > MAX_PARTNERS_PER_MOVE) {
    throw new ServiceError(
      "too_many_partners",
      `Move at most ${MAX_PARTNERS_PER_MOVE} partners at once`,
    );
  }
  if (ids.length === 0) return { moved: 0, programId: null };
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: partners.id, programId: partners.programId })
      .from(partners)
      .where(inArray(partners.id, ids));
    if (rows.length !== ids.length) throw notFound("Partner");
    const programIds = new Set(rows.map((row) => row.programId));
    if (programIds.size !== 1) {
      throw new ServiceError(
        "different_programs",
        "All selected partners must be in the same program",
      );
    }
    const programId = rows[0]?.programId ?? null;
    if (groupId !== null) {
      const [group] = await tx
        .select({ programId: partnerGroups.programId })
        .from(partnerGroups)
        .where(eq(partnerGroups.id, groupId))
        .for("key share");
      if (!group) throw notFound("Group");
      if (group.programId !== programId) {
        throw new ServiceError("different_program", "That group belongs to another program");
      }
    }
    await tx.update(partners).set({ groupId }).where(inArray(partners.id, ids));
    await tx.insert(auditEvents).values(
      ids.map((partnerId) => ({
        id: createId("aud"),
        type: "partner.group_set",
        actorUserId,
        subjectType: "partner",
        subjectId: partnerId,
        data: { groupId, cleared: groupId === null },
      })),
    );
    return { moved: ids.length, programId };
  });
}
