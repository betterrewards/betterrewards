import { createId } from "@betterrewards/core";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../../apps/app/src/server/db/index";
import { programs, settings, users } from "../../apps/app/src/server/db/schema/index";
import { saveRevenueCatConfig } from "../../apps/app/src/server/billing/providers/revenuecat/config";
import { createOwner } from "../../apps/app/src/server/services/owner";
import { createPartner } from "../../apps/app/src/server/services/partners";
import { createProgram, type ProgramInput } from "../../apps/app/src/server/services/programs";
import { env } from "./env";

// Puts the stack's database into the state a test starts from, through the app's own services
// (the same code the UI calls), so each test sets up only what it is about and none depends on
// another having run first.

/**
 * Empties every application table (migrations and the job queue's schema are kept), then puts
 * back the instance's tenant and settings as the migrations seed them. Ledger guards refuse truncation, so they are
 * bypassed for this session only (replica role: the stack's user owns the database).
 */
export async function resetInstance(db: Database): Promise<void> {
  const tables = await db.execute<{ name: string }>(
    sql`select tablename as name from pg_tables where schemaname = 'public'`,
  );
  const names = tables.rows.map((row) => row.name);
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(
      sql`truncate table ${sql.join(
        names.map((name) => sql.identifier(name)),
        sql`, `,
      )} restart identity cascade`,
    );
    await tx.execute(sql`select create_tenant('default')`);
  });
}

/** The instance owner (as `create-owner` makes it). */
export async function seedOwner(db: Database, email = env.ownerEmail): Promise<string> {
  return (await createOwner(db, email)).userId;
}

export const BRAND = { name: "Acme Analytics", website: "https://www.saas.example.com/" };

/** The setup wizard's brand step done (its first, required step). */
export async function seedBrand(db: Database): Promise<void> {
  await db
    .update(settings)
    .set({ businessName: BRAND.name, websiteUrl: BRAND.website })
    .where(eq(settings.id, 1));
}

/** A brand and a finished setup wizard, so the owner lands on the dashboard. */
export async function seedFinishedSetup(db: Database): Promise<void> {
  await seedBrand(db);
  await db.update(settings).set({ onboardingCompletedAt: new Date() }).where(eq(settings.id, 1));
}

export async function seedProgram(
  db: Database,
  ownerId: string,
  overrides: Partial<ProgramInput> = {},
): Promise<{ id: string; slug: string }> {
  const id = await createProgram(
    db,
    null,
    {
      name: "Acme Partner Program",
      destinationUrl: "https://www.saas.example.com/",
      rate: { type: "percent", bps: 2500 },
      duration: { kind: "lifetime" },
      holdDays: 0,
      attributionWindowDays: 30,
      discount: null,
      webProductIds: [],
      ...overrides,
    },
    ownerId,
  );
  const [row] = await db.select({ slug: programs.slug }).from(programs).where(eq(programs.id, id));
  if (!row) throw new Error("program not created");
  return { id, slug: row.slug };
}

/** An approved partner whose own setup wizard is done (it lands on the portal). */
export async function seedPartner(
  db: Database,
  input: { programId: string; ownerId: string; name: string; email: string },
): Promise<string> {
  // The account first: a partner is linked to the user with its email when there is one.
  await db.insert(users).values({
    id: createId("usr"),
    email: input.email,
    name: input.name,
    role: "partner",
    onboardingCompletedAt: new Date(),
  });
  return createPartner(
    db,
    null,
    {
      name: input.name,
      email: input.email,
      programId: input.programId,
      externalId: null,
      approve: true,
    },
    input.ownerId,
  );
}

/** RevenueCat switched on with a known webhook secret (to sign the test's deliveries). */
export async function seedRevenueCat(db: Database, ownerId: string, webhookSecret: string) {
  if (!env.authSecret) throw new Error("AUTH_SECRET is not set: the stack's secret seals it");
  await saveRevenueCatConfig(
    db,
    {
      AUTH_SECRET: env.authSecret,
      PREVIOUS_AUTH_SECRET: undefined,
      REVENUECAT_WEBHOOK_SECRET: undefined,
      REVENUECAT_MODE: undefined,
    },
    { enabled: true, mode: "sandbox", webhookSecret, actorUserId: ownerId },
  );
}
