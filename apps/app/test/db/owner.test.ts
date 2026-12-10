import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { users } from "~/server/db/schema/index";
import { createOwner, hasOwner } from "~/server/services/owner";
import { createTestDatabase } from "../helpers/test-db";

describe("create-owner", () => {
  let db: Database;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
  });
  afterAll(async () => {
    await drop?.();
  });
  // Each test owns the users table: owner state left by another test (in any order)
  // must not leak in.
  beforeEach(async () => {
    await db.delete(users);
  });

  it("creates the owner account (the person then signs in by magic link)", async () => {
    expect(await hasOwner(db)).toBe(false);
    const result = await createOwner(db, " Owner@Example.com ");
    expect(result).toMatchObject({ email: "owner@example.com", outcome: "created", demoted: [] });
    expect(await hasOwner(db)).toBe(true);
  });

  it("is idempotent for the same email", async () => {
    await createOwner(db, "owner@example.com");
    expect((await createOwner(db, "owner@example.com")).outcome).toBe("unchanged");
  });

  it("refuses a second owner unless --replace, which demotes the old owner to admin", async () => {
    await createOwner(db, "owner@example.com");
    await db
      .insert(users)
      .values({ id: "usr_partner", email: "next@example.com", role: "partner" });
    await expect(createOwner(db, "next@example.com")).rejects.toThrow(/--replace/);

    const result = await createOwner(db, "next@example.com", { replace: true });
    expect(result).toMatchObject({ outcome: "promoted", demoted: ["owner@example.com"] });
    const [old] = await db.select().from(users).where(eq(users.email, "owner@example.com"));
    expect(old?.role).toBe("admin");
    expect(await db.$count(users, eq(users.role, "owner"))).toBe(1);
  });

  it("rejects something that is not an email", async () => {
    await expect(createOwner(db, "not-an-email")).rejects.toThrow(/Not an email/);
  });
});
