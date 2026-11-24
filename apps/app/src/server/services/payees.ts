import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/index";
import { payeeDetails } from "../db/schema/index";
import { recordAudit } from "./audit";

// Partners tell the owner how to pay them. Payouts stay manual: the owner sees these details in
// the payout CSV and pays outside betterrewards. Encrypted at rest so a database dump alone does
// not reveal bank details; the key is derived from AUTH_SECRET (rotating it makes partners
// re-enter their details).

export const PAYEE_METHODS = ["paypal", "wise", "bank_transfer", "other"] as const;
export type PayeeMethod = (typeof PAYEE_METHODS)[number];

export const payeeInputSchema = z
  .object({
    method: z.enum(PAYEE_METHODS),
    details: z.string().trim().min(3).max(1000),
    /** For the owner's records and payout statements. */
    legalName: z.string().trim().max(200).nullable().optional(),
    taxId: z.string().trim().max(64).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (
      (value.method === "paypal" || value.method === "wise") &&
      !z.email().safeParse(value.details).success
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["details"],
        message: "Enter a valid email address",
      });
    }
  });

function key(authSecret: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", authSecret, "betterrewards", "betterrewards:payee-details", 32),
  );
}

export function encryptPayeeDetails(authSecret: string, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(authSecret), iv);
  const body = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `${iv.toString("base64url")}.${body.toString("base64url")}`;
}

/** Null when the value cannot be decrypted (for example after AUTH_SECRET changed). */
export function decryptPayeeDetails(authSecret: string, value: string): string | null {
  try {
    const [ivPart, bodyPart] = value.split(".");
    if (!ivPart || !bodyPart) return null;
    const body = Buffer.from(bodyPart, "base64url");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key(authSecret),
      Buffer.from(ivPart, "base64url"),
    );
    decipher.setAuthTag(body.subarray(body.length - 16));
    return Buffer.concat([
      decipher.update(body.subarray(0, body.length - 16)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}

export type PayeeDetails = {
  method: PayeeMethod;
  details: string | null;
  legalName: string | null;
  taxId: string | null;
  updatedAt: Date;
};

function readRow(authSecret: string, row: typeof payeeDetails.$inferSelect): PayeeDetails {
  let tax: { legalName?: unknown; taxId?: unknown } = {};
  if (row.taxEncrypted) {
    try {
      tax = JSON.parse(decryptPayeeDetails(authSecret, row.taxEncrypted) ?? "{}");
    } catch {
      tax = {};
    }
  }
  return {
    method: row.method,
    details: decryptPayeeDetails(authSecret, row.detailsEncrypted),
    legalName: typeof tax.legalName === "string" ? tax.legalName : null,
    taxId: typeof tax.taxId === "string" ? tax.taxId : null,
    updatedAt: row.updatedAt,
  };
}

export async function getPayeeDetails(
  db: Database,
  authSecret: string,
  userId: string,
): Promise<PayeeDetails | null> {
  const [row] = await db.select().from(payeeDetails).where(eq(payeeDetails.userId, userId));
  return row ? readRow(authSecret, row) : null;
}

/** Details for several accounts at once (payout CSV, partner pages). */
export async function payeeDetailsByUser(
  db: Database,
  authSecret: string,
  userIds: string[],
): Promise<Map<string, PayeeDetails>> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Map();
  const rows = await db.select().from(payeeDetails).where(inArray(payeeDetails.userId, ids));
  return new Map(rows.map((row) => [row.userId, readRow(authSecret, row)]));
}

export async function savePayeeDetails(
  db: Database,
  authSecret: string,
  userId: string,
  input: z.infer<typeof payeeInputSchema>,
): Promise<void> {
  const values = {
    method: input.method,
    detailsEncrypted: encryptPayeeDetails(authSecret, input.details),
    taxEncrypted:
      input.legalName || input.taxId
        ? encryptPayeeDetails(
            authSecret,
            JSON.stringify({ legalName: input.legalName || null, taxId: input.taxId || null }),
          )
        : null,
  };
  await db
    .insert(payeeDetails)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: payeeDetails.userId, set: values });
  // The audit log records that details changed, never the details.
  await recordAudit(db, {
    type: "payee_details.updated",
    actorUserId: userId,
    subjectType: "user",
    subjectId: userId,
    data: { method: input.method },
  });
}
