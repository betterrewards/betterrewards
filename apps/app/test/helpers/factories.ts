import type { Database } from "~/server/db/index";
import { settings, users, webProducts } from "~/server/db/schema/index";
import { createPartner } from "~/server/services/partners";
import { createProgram, type ProgramInput } from "~/server/services/programs";
import type { PromotionCodeIssuer } from "~/server/billing/promotion-codes";

/**
 * Seed factories for integration tests: one place owns the default owner/program/partner
 * shapes, so a change to a service input is a one-file fix instead of a sweep through every
 * suite that hand-rolls the same literals. Override only what the scenario is about.
 */

type UserInsert = typeof users.$inferInsert;

let partnerSequence = 0;

/** Inserts a user row; defaults to the owner account most suites start from. */
export async function seedUser(db: Database, overrides: Partial<UserInsert> = {}): Promise<string> {
  const id = overrides.id ?? "usr_owner";
  await db.insert(users).values({
    id,
    email: overrides.email ?? "owner@example.com",
    role: overrides.role ?? "owner",
    ...overrides,
  });
  return id;
}

/** Inserts the singleton settings row. */
export async function seedSettings(
  db: Database,
  overrides: Partial<typeof settings.$inferInsert> = {},
): Promise<void> {
  await db.insert(settings).values({ id: 1, businessName: "Acme", ...overrides });
}

/** A valid program input; override the fields the scenario varies. */
export function programInput(overrides: Partial<ProgramInput> = {}): ProgramInput {
  return {
    name: "Partners",
    destinationUrl: "https://saas.example.com/",
    rate: { type: "percent", bps: 2000 },
    duration: { kind: "lifetime" },
    holdDays: 30,
    attributionWindowDays: 30,
    discount: null,
    webProductIds: ["prod_pro"],
    ...overrides,
  };
}

/** Creates a program with {@link programInput} defaults. */
export async function createProgramForTest(
  db: Database,
  overrides: Partial<ProgramInput> = {},
  options: { actorUserId?: string; promotions?: PromotionCodeIssuer | null } = {},
): Promise<string> {
  const input = programInput(overrides);
  // A program pays on products of the imported catalog: stand in for the import.
  if (input.webProductIds.length > 0) {
    await db
      .insert(webProducts)
      .values(input.webProductIds.map((id) => ({ id, name: id, active: true })))
      .onConflictDoNothing();
  }
  return createProgram(db, options.promotions ?? null, input, options.actorUserId ?? "usr_owner");
}

export type PartnerInput = Parameters<typeof createPartner>[2];

/**
 * A partner input with a unique name/email per call (sequence-suffixed), so suites creating
 * several partners do not collide on the defaults; override what the scenario asserts on
 * (for example the name, when the referral code is derived from it).
 */
export function partnerInput(
  programId: string,
  overrides: Partial<PartnerInput> = {},
): PartnerInput {
  partnerSequence += 1;
  const seq = partnerSequence;
  return {
    name: `Partner ${seq}`,
    email: `partner${seq}@example.com`,
    programId,
    externalId: null,
    approve: true,
    ...overrides,
  };
}

/** Creates a partner with {@link partnerInput} defaults. */
export async function createPartnerForTest(
  db: Database,
  programId: string,
  overrides: Partial<PartnerInput> = {},
  options: { actorUserId?: string; promotions?: PromotionCodeIssuer | null } = {},
): Promise<string> {
  return createPartner(
    db,
    options.promotions ?? null,
    partnerInput(programId, overrides),
    options.actorUserId ?? "usr_owner",
  );
}
