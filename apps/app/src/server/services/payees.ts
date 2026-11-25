import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { type SecretList, sealSecret, unsealSecret } from "../crypto";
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

const PAYEE_SECRET_PURPOSE = "betterrewards:payee-details";

export function encryptPayeeDetails(authSecret: string, plaintext: string): string {
  return sealSecret(authSecret, PAYEE_SECRET_PURPOSE, plaintext);
}

/** Null when the value cannot be decrypted (for example after AUTH_SECRET changed). */
export function decryptPayeeDetails(authSecret: SecretList, value: string): string | null {
  return unsealSecret(authSecret, PAYEE_SECRET_PURPOSE, value);
}

export type PayeeDetails = {
  method: PayeeMethod;
  details: string | null;
  legalName: string | null;
  taxId: string | null;
  updatedAt: Date;
};

function readRow(authSecret: SecretList, row: typeof payeeDetails.$inferSelect): PayeeDetails {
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
  authSecret: SecretList,
  userId: string,
): Promise<PayeeDetails | null> {
  const [row] = await db.select().from(payeeDetails).where(eq(payeeDetails.userId, userId));
  return row ? readRow(authSecret, row) : null;
}

/** Details for several accounts at once (payout CSV, partner pages). */
export async function payeeDetailsByUser(
  db: Database,
  authSecret: SecretList,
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
