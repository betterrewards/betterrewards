import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import {
  commissionEntries,
  commissionEntryEvents,
  networkConnection,
  partners,
  programs,
  referrals,
  settings,
  billingEvents,
} from "~/server/db/schema/index";
import { createTestDatabase } from "../helpers/test-db";

const codeOf = (value: unknown): string | undefined =>
  typeof value === "object" && value !== null && "code" in value && typeof value.code === "string"
    ? value.code
    : undefined;

/** The Postgres error code behind a Drizzle query failure (drizzle wraps the driver error). */
async function pgErrorCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    return codeOf(cause) ?? codeOf(error);
  }
  return undefined;
}

describe("database schema", () => {
  let db: Database;
  let drop: () => Promise<void>;
  const availableAt = new Date("2026-07-15T00:00:00.000Z");

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db.insert(programs).values({
      id: "prg_test",
      name: "Default",
      slug: "default",
      isDefault: true,
      destinationUrl: "https://saas.example.com/",
      rateType: "percent",
      rateBps: 2000,
      durationKind: "first_payment",
      holdDays: 30,
      attributionWindowDays: 30,
    });
    await db.insert(partners).values({
      id: "ptr_test",
      programId: "prg_test",
      status: "approved",
      name: "Test Partner",
      email: "partner@example.com",
    });
    await db.insert(referrals).values({
      id: "ref_test",
      partnerId: "ptr_test",
      customerKey: "cus_test",
      source: "click",
    });
  });

  afterAll(async () => {
    await drop?.();
  });

  const earning = (id: string, paymentKey: string) => ({
    id,
    partnerId: "ptr_test",
    referralId: "ref_test",
    programId: "prg_test",
    kind: "earning" as const,
    amount: 2_000,
    currency: "usd",
    availableAt,
    paymentKey,
  });

  it("seeds the settings singleton and keeps it single", async () => {
    expect(await db.select().from(settings)).toHaveLength(1);
    expect(await pgErrorCode(db.insert(settings).values({ id: 2 }))).toBe("23514");
  });

  it("stores network product identity with the renamed product hash", async () => {
    await db.insert(networkConnection).values({
      id: 1,
      networkUrl: "https://app.betterrewards.network",
      instanceId: "ins_test",
      productId: "prd_test",
      productSlug: "test-product",
      companyName: "Test Company",
      publicKey: "test-public-key",
      status: "disconnected",
      productHash: "product-hash",
    });
    const [connection] = await db.select().from(networkConnection);
    expect(connection).toMatchObject({
      productId: "prd_test",
      productSlug: "test-product",
      companyName: "Test Company",
      productHash: "product-hash",
    });
    const columns = await db.execute<{ column_name: string }>(
      sql`select column_name from information_schema.columns where table_name = 'network_connection'`,
    );
    const names = columns.rows.map((row) => row.column_name);
    expect(names).toEqual(
      expect.arrayContaining([
        "company_id",
        "product_id",
        "product_slug",
        "company_name",
        "product_hash",
      ]),
    );
    expect(names).not.toContain("company_hash");
  });

  it("creates the rate-limit table unlogged", async () => {
    const result = await db.execute<{ relpersistence: string }>(
      sql`select relpersistence from pg_class where relname = 'request_rate_limits'`,
    );
    expect(result.rows[0]?.relpersistence).toBe("u");
  });

  it("refuses a second row for the same Stripe event id", async () => {
    const event = {
      id: "evt_123",
      eventType: "invoice.paid",
      provider: "stripe" as const,
      environment: "Sandbox",
      providerCreatedAt: new Date("2026-06-10T08:00:00.000Z"),
    };
    await db.insert(billingEvents).values(event);
    expect(await pgErrorCode(db.insert(billingEvents).values(event))).toBe("23505");
  });

  it("checks program rate shapes", async () => {
    expect(
      await pgErrorCode(
        db.insert(programs).values({
          id: "prg_bad",
          name: "Bad",
          slug: "bad",
          destinationUrl: "https://saas.example.com/",
          rateType: "flat",
          rateBps: 2000,
          durationKind: "first_payment",
          holdDays: 30,
          attributionWindowDays: 30,
        }),
      ),
    ).toBe("23514");
  });

  describe("commission ledger guards", () => {
    it("logs the initial pending state on insert", async () => {
      await db.insert(commissionEntries).values(earning("ent_a", "pi_a"));
      const events = await db
        .select()
        .from(commissionEntryEvents)
        .where(eq(commissionEntryEvents.entryId, "ent_a"));
      expect(events.map((e) => [e.fromState, e.toState])).toEqual([[null, "pending"]]);
    });

    it("refuses entries that do not start pending", async () => {
      expect(
        await pgErrorCode(
          db.insert(commissionEntries).values({ ...earning("ent_b", "pi_b"), state: "approved" }),
        ),
      ).toBe("23514");
    });

    it("allows only one earning per Stripe payment", async () => {
      await db.insert(commissionEntries).values(earning("ent_dup1", "pi_dup"));
      expect(
        await pgErrorCode(db.insert(commissionEntries).values(earning("ent_dup2", "pi_dup"))),
      ).toBe("23505");
    });

    it("enforces earning and reversal shapes", async () => {
      expect(
        await pgErrorCode(
          db.insert(commissionEntries).values({ ...earning("ent_neg", "pi_neg"), amount: -5 }),
        ),
      ).toBe("23514");
      expect(
        await pgErrorCode(
          db.insert(commissionEntries).values({
            ...earning("ent_rev_bad", "pi_rev_bad"),
            kind: "reversal",
            amount: -500,
          }),
        ),
      ).toBe("23514");
      await db.insert(commissionEntries).values(earning("ent_rev_target", "pi_rev_target"));
      await db.insert(commissionEntries).values({
        ...earning("ent_rev_ok", "unused"),
        kind: "reversal",
        amount: -500,
        paymentKey: null,
        reversesEntryId: "ent_rev_target",
      });
    });

    it("refuses changes to anything but the state", async () => {
      await db.insert(commissionEntries).values(earning("ent_c", "pi_c"));
      expect(
        await pgErrorCode(
          db.update(commissionEntries).set({ amount: 1 }).where(eq(commissionEntries.id, "ent_c")),
        ),
      ).toBe("23001");
      // The event an entry was recorded from (renamed from stripe_event_id) is guarded too.
      expect(
        await pgErrorCode(
          db
            .update(commissionEntries)
            .set({ sourceEventId: "evt_other" })
            .where(eq(commissionEntries.id, "ent_c")),
        ),
      ).toBe("23001");
    });

    it("moves state forward, stamps it, and logs the transition", async () => {
      await db.insert(commissionEntries).values(earning("ent_d", "pi_d"));
      await db
        .update(commissionEntries)
        .set({ state: "approved" })
        .where(eq(commissionEntries.id, "ent_d"));
      const [row] = await db
        .select()
        .from(commissionEntries)
        .where(eq(commissionEntries.id, "ent_d"));
      expect(row?.state).toBe("approved");
      expect(row?.approvedAt).toBeInstanceOf(Date);

      const events = await db
        .select()
        .from(commissionEntryEvents)
        .where(eq(commissionEntryEvents.entryId, "ent_d"));
      expect(events.map((e) => e.toState)).toEqual(["pending", "approved"]);
    });

    it("refuses backward transitions", async () => {
      await db.insert(commissionEntries).values(earning("ent_back", "pi_back"));
      await db
        .update(commissionEntries)
        .set({ state: "approved" })
        .where(eq(commissionEntries.id, "ent_back"));
      expect(
        await pgErrorCode(
          db
            .update(commissionEntries)
            .set({ state: "pending" })
            .where(eq(commissionEntries.id, "ent_back")),
        ),
      ).toBe("23514");
    });

    it("refuses deletes and truncation", async () => {
      await db.insert(commissionEntries).values(earning("ent_del", "pi_del"));
      expect(
        await pgErrorCode(db.delete(commissionEntries).where(eq(commissionEntries.id, "ent_del"))),
      ).toBe("23001");
      expect(await pgErrorCode(db.execute(sql`truncate commission_entries cascade`))).toBe("23001");
    });

    it("keeps the transition log append-only", async () => {
      // Its own entry, so the log has a row to refuse whatever ran before (row triggers).
      await db.insert(commissionEntries).values(earning("ent_log", "pi_log"));
      const ownLog = eq(commissionEntryEvents.entryId, "ent_log");
      expect(await pgErrorCode(db.delete(commissionEntryEvents).where(ownLog))).toBe("23001");
      expect(
        await pgErrorCode(db.update(commissionEntryEvents).set({ reason: "edited" }).where(ownLog)),
      ).toBe("23001");
    });
  });
});
