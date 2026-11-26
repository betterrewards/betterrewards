import { createId } from "@betterrewards/core";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/index";
import { users } from "../db/schema/index";
import { recordAudit } from "./audit";
import { ServiceError } from "./errors";

export type CreateOwnerResult = {
  userId: string;
  email: string;
  /** "created": new account; "promoted": an existing account became owner. */
  outcome: "created" | "promoted" | "unchanged";
  /** Previous owners demoted to admin (only with `replace`). */
  demoted: string[];
};

/**
 * Makes `email` the owner of this instance (run once after deploying, from the shell:
 * `node worker/index.mjs create-owner you@example.com`). The account is created if needed; the
 * owner then signs in with a magic link or Google. There is one owner: when another owner
 * exists the call is refused unless `replace` is set, which demotes the old owner to admin.
 */
export async function createOwner(
  db: Database,
  rawEmail: string,
  options: { replace: boolean } = { replace: false },
): Promise<CreateOwnerResult> {
  const parsed = z.email().safeParse(rawEmail.trim());
  if (!parsed.success) throw new ServiceError("invalid_email", `Not an email address: ${rawEmail}`);
  const email = parsed.data.toLowerCase();

  return db.transaction(async (tx) => {
    const others = await tx
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(and(eq(users.role, "owner"), ne(users.email, email)));
    if (others.length > 0 && !options.replace) {
      throw new ServiceError(
        "owner_exists",
        `This instance already has an owner (${others.map((o) => o.email).join(", ")}). ` +
          "Pass --replace to hand ownership over; the current owner becomes an admin.",
      );
    }
    if (others.length > 0) {
      await tx
        .update(users)
        .set({ role: "admin" })
        .where(and(eq(users.role, "owner"), ne(users.email, email)));
    }

    const [existing] = await tx.select().from(users).where(eq(users.email, email));
    let userId: string;
    let outcome: CreateOwnerResult["outcome"];
    if (existing) {
      userId = existing.id;
      outcome = existing.role === "owner" ? "unchanged" : "promoted";
      if (outcome === "promoted")
        await tx.update(users).set({ role: "owner" }).where(eq(users.id, userId));
    } else {
      userId = createId("usr");
      outcome = "created";
      await tx.insert(users).values({ id: userId, email, role: "owner" });
    }

    await recordAudit(tx, {
      type: "owner.set",
      subjectType: "user",
      subjectId: userId,
      data: { email, outcome, demoted: others.map((o) => o.email) },
    });
    return { userId, email, outcome, demoted: others.map((o) => o.email) };
  });
}

/**
 * OWNER_EMAIL (one-click deploys): makes the signed-in user the owner when their address is
 * OWNER_EMAIL and the instance has no owner yet. Signing in proves control of the address.
 * Returns whether they became the owner.
 */
export async function claimOwnerFromEnv(
  db: Database,
  userId: string,
  ownerEmail: string,
): Promise<boolean> {
  const [user] = await db
    .select({ email: users.email, role: users.role })
    .from(users)
    .where(eq(users.id, userId));
  if (!user || user.role === "owner" || user.email.toLowerCase() !== ownerEmail.toLowerCase()) {
    return false;
  }
  if (await hasOwner(db)) return false;
  try {
    await createOwner(db, user.email);
    return true;
  } catch (error) {
    // Someone else became the owner in the meantime.
    if (error instanceof ServiceError && error.code === "owner_exists") return false;
    throw error;
  }
}

export async function hasOwner(db: Database): Promise<boolean> {
  return (await db.$count(users, eq(users.role, "owner"))) > 0;
}
