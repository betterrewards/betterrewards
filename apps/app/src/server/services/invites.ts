import { isProgramOpen } from "@betterrewards/core";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/index";
import { partners, programs } from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import { recordAudit } from "./audit";
import { notFound, ServiceError } from "./errors";

const MAX_INVITES = 200;
const emailSchema = z.email();

export type InviteLine = { name: string | null; email: string };

/** One person per line: `email`, `Name, email` or `Name <email>`. */
export function parseInviteLines(text: string): { valid: InviteLine[]; invalid: string[] } {
  const seen = new Set<string>();
  const valid: InviteLine[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const angle = line.match(/^(.*)<([^<>]+)>$/);
    const parts = angle
      ? [angle[1] ?? "", angle[2] ?? ""]
      : line.includes(",")
        ? [line.slice(0, line.lastIndexOf(",")), line.slice(line.lastIndexOf(",") + 1)]
        : ["", line];
    const email = (parts[1] ?? "").trim().toLowerCase();
    if (!emailSchema.safeParse(email).success) {
      invalid.push(line.slice(0, 120));
      continue;
    }
    if (seen.has(email)) continue;
    seen.add(email);
    valid.push({ name: (parts[0] ?? "").trim().slice(0, 120) || null, email });
  }
  return { valid, invalid };
}

/** Emails people the program's join link. They apply like anyone else; no account is created. */
export async function invitePartners(
  db: Database,
  jobs: JobSender,
  input: { programId: string; text: string; actorUserId: string },
  now = new Date(),
) {
  const [program] = await db.select().from(programs).where(eq(programs.id, input.programId));
  if (!program) throw notFound("Program");
  if (!isProgramOpen(program, now)) {
    throw new ServiceError("program_closed", "This program has ended. Restore it first.");
  }
  const { valid, invalid } = parseInviteLines(input.text);
  if (valid.length > MAX_INVITES) {
    throw new ServiceError("too_many_invites", `Invite at most ${MAX_INVITES} people at a time`);
  }
  const members = await db
    .select({ email: sql<string>`lower(${partners.email})` })
    .from(partners)
    .where(eq(partners.programId, program.id));
  const taken = new Set(members.map((row) => row.email));
  const toInvite = valid.filter((row) => !taken.has(row.email));
  for (const row of toInvite) {
    await jobs.send(
      QUEUES.notification,
      { type: "partner_invited", programId: program.id, email: row.email, name: row.name },
      { singletonKey: `invite:${program.id}:${row.email}` },
    );
  }
  if (toInvite.length > 0) {
    await recordAudit(db, {
      type: "partner.invited",
      actorUserId: input.actorUserId,
      subjectType: "program",
      subjectId: program.id,
      data: { count: toInvite.length },
    });
  }
  return { invited: toInvite.length, alreadyMembers: valid.length - toInvite.length, invalid };
}
