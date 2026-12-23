import { isProgramOpen } from "@betterrewards/core";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { PromotionCodeIssuer } from "../billing/promotion-codes";
import { pgErrorCode, UNIQUE_VIOLATION } from "../db/errors";
import type { Database } from "../db/index";
import { partners, programs, users } from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import { partnerAgreement } from "./branding";
import { emitChange, partnerChanged } from "./change-events";
import { customCodeSchema } from "./codes";
import { notFound, ServiceError } from "./errors";
import { applyToProgram } from "./partners";

// Applications that reach the instance through its Admin API, e.g. from a partner directory.
// Each becomes one partner membership (pending unless the owner auto-approves), reviewed in
// the console like any other. `source` + `source_ref` make a retried request return the same
// membership.

const sourceAttributeSchema = z.object({
  label: z.string().trim().min(1).max(60),
  value: z.string().trim().min(1).max(200),
  url: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .nullable()
    .optional(),
});

export const applicationInputSchema = z.object({
  /** Who sent the application, e.g. `directory`: lowercase letters, digits, `.`, `_`, `-`. */
  source: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,39}$/, "use 1-40 lowercase letters, digits, '.', '_' or '-'"),
  /** The sender's own id for the application. */
  sourceRef: z.string().trim().min(1).max(200),
  programId: z.string().min(1).max(64),
  email: z.email().max(254),
  name: z.string().trim().min(1).max(120),
  note: z.string().trim().max(2000).nullable().optional(),
  requestedCode: customCodeSchema.nullable().optional(),
  /**
   * The partner agreement version the applicant accepted (GET /instance gives the current
   * one). Required while the owner has an agreement.
   */
  acceptedTermsVersion: z.string().max(64).nullable().optional(),
  /** The applicant's language: the emails about this application use it. */
  locale: z.enum(["en", "zh"]).nullable().optional(),
  /** Facts the sender shows the owner next to the application. */
  attributes: z.array(sourceAttributeSchema).max(10).default([]),
});

export type ApplicationInput = z.output<typeof applicationInputSchema>;

export type ApplicationResult = {
  partner: typeof partners.$inferSelect;
  /** False when the request repeated an earlier one, or the email already belongs here. */
  created: boolean;
};

async function bySourceRef(db: Database, input: ApplicationInput) {
  const [row] = await db
    .select()
    .from(partners)
    .where(
      and(
        eq(partners.source, input.source),
        eq(partners.sourceRef, input.sourceRef),
        eq(partners.programId, input.programId),
      ),
    );
  return row;
}

/** Records one external application. Throws ServiceError for what the sender can fix. */
export async function submitApplication(
  db: Database,
  promotions: PromotionCodeIssuer | null,
  input: ApplicationInput,
  now = new Date(),
): Promise<ApplicationResult> {
  const repeated = await bySourceRef(db, input);
  if (repeated) {
    // The sender may know more by now; nothing else about the membership changes.
    const attributes = input.attributes.map((entry) => ({ ...entry, url: entry.url ?? null }));
    if (JSON.stringify(repeated.sourceAttributes ?? []) !== JSON.stringify(attributes)) {
      const [updated] = await db
        .update(partners)
        .set({ sourceAttributes: attributes })
        .where(eq(partners.id, repeated.id))
        .returning();
      await emitChange(db, partnerChanged(repeated), now);
      return { partner: updated ?? repeated, created: false };
    }
    return { partner: repeated, created: false };
  }

  const [program] = await db
    .select({ status: programs.status, endsAt: programs.endsAt })
    .from(programs)
    .where(eq(programs.id, input.programId));
  if (!program) throw notFound("Program");
  if (!isProgramOpen(program, now)) {
    throw new ServiceError("program_closed", "This program has ended", 409);
  }

  const email = input.email.toLowerCase();
  const [account] = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`);
  if (account && account.role !== "partner") {
    throw new ServiceError("staff_email", "This email belongs to the instance's team", 409);
  }

  const agreement = await partnerAgreement(db);
  if (agreement && input.acceptedTermsVersion !== agreement.version) {
    throw new ServiceError(
      "terms_not_accepted",
      `The applicant must accept partner agreement version ${agreement.version}`,
      409,
    );
  }

  const apply = () =>
    applyToProgram(
      db,
      promotions,
      {
        userId: account?.id ?? null,
        email,
        program: { id: input.programId },
        name: input.name,
        note: input.note || null,
        customCode: input.requestedCode ?? null,
        acceptedTerms: agreement !== null,
        locale: input.locale ?? null,
        source: {
          source: input.source,
          sourceRef: input.sourceRef,
          attributes: input.attributes.map((entry) => ({ ...entry, url: entry.url ?? null })),
        },
      },
      now,
    );
  try {
    const partner = await apply();
    const created = partner.source === input.source && partner.sourceRef === input.sourceRef;
    return { partner, created };
  } catch (error) {
    // The same application sent twice at once: the second insert loses the race.
    if (pgErrorCode(error) === UNIQUE_VIOLATION) {
      const winner = await bySourceRef(db, input);
      if (winner) return { partner: winner, created: false };
    }
    throw error;
  }
}

/** The email an application starts: the welcome when auto-approved, else the staff's notice. */
export async function notifyApplication(
  jobs: JobSender,
  partner: Pick<typeof partners.$inferSelect, "id" | "status" | "statusChangedAt">,
): Promise<void> {
  if (partner.status !== "approved" && partner.status !== "pending") return;
  await jobs.send(
    QUEUES.notification,
    {
      type: partner.status === "approved" ? "partner_approved" : "partner_applied",
      partnerId: partner.id,
    },
    { singletonKey: `applied:${partner.id}:${partner.statusChangedAt?.getTime() ?? 0}` },
  );
}
