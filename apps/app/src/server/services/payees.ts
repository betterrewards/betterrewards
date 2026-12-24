import {
  PAYEE_METHODS,
  type PayeeMethod,
  payoutComparisonKey,
  type PayoutComparisonKey,
} from "@betterrewards/core";
import { and, asc, eq, gt, inArray, isNotNull, like, not, notExists, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  formatStructuredPayeeSummary,
  type StructuredPayee,
  structuredPayeeSchema,
} from "../../lib/payee-structured";
import { isOwnedSecret, type SecretList, sealSecret, unsealSecret } from "../crypto";
import type { Database, Executor } from "../db/index";
import { partners, payeeDetails, payouts } from "../db/schema/index";
import { type JobSender, QUEUES } from "../queue";
import { keyedRequestSlot, oncePerRequestFor } from "../request-cache";
import { recordAudit } from "./audit";
import { ServiceError } from "./errors";

// Partners tell the owner how to pay them. Encrypted at rest so a database dump alone does
// not reveal bank details; the key is derived from AUTH_SECRET (rotating it requires
// PREVIOUS_AUTH_SECRET or re-entry). Each value is bound to its account, so moving one partner's
// details into another's row does not redirect their money.

export { PAYEE_METHODS, type PayeeMethod };

const PAYPAL_PAYER_ID = /^[A-Z0-9]{13}$/;

export const payeeInputSchema = z
  .object({
    method: z.enum(PAYEE_METHODS),
    details: z.string().trim().max(1000).optional().default(""),
    structured: structuredPayeeSchema.nullable().optional(),
    /** For the owner's records and payout statements. */
    legalName: z.string().trim().max(200).nullable().optional(),
    taxId: z.string().trim().max(64).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.method === "paypal") {
      const ok =
        z.email().safeParse(value.details).success || PAYPAL_PAYER_ID.test(value.details.trim());
      if (!ok) {
        ctx.addIssue({
          code: "custom",
          path: ["details"],
          message: "Enter a valid PayPal email address or 13-character Payer ID",
        });
      }
      return;
    }
    if (value.method === "wise") {
      if (!z.email().safeParse(value.details).success) {
        ctx.addIssue({
          code: "custom",
          path: ["details"],
          message: "Enter a valid Wise email address",
        });
      }
      return;
    }
    if (value.method === "alipay") {
      if (value.structured && value.structured.kind !== "alipay") {
        ctx.addIssue({
          code: "custom",
          path: ["structured"],
          message: "Alipay details are required",
        });
        return;
      }
      if (!value.structured && value.details.trim().length < 3) {
        ctx.addIssue({
          code: "custom",
          path: ["structured"],
          message: "Enter your Alipay ID and legal name in Pinyin",
        });
      }
      return;
    }
    if (value.method === "bank_transfer") {
      if (value.structured && value.structured.kind !== "bank_transfer") {
        ctx.addIssue({
          code: "custom",
          path: ["structured"],
          message: "Bank account details are required",
        });
        return;
      }
      if (!value.structured && value.details.trim().length < 3) {
        ctx.addIssue({
          code: "custom",
          path: ["details"],
          message: "Enter your bank account details",
        });
      }
      return;
    }
    if (value.details.trim().length < 3) {
      ctx.addIssue({
        code: "custom",
        path: ["details"],
        message: "Enter payout details (at least 3 characters)",
      });
    }
  });

const PAYEE_SECRET_PURPOSE = "betterrewards:payee-details";

export function encryptPayeeDetails(authSecret: string, userId: string, plaintext: string): string {
  return sealSecret(authSecret, PAYEE_SECRET_PURPOSE, plaintext, userId);
}

/** Null when the value cannot be decrypted (for example after AUTH_SECRET changed). */
export function decryptPayeeDetails(
  authSecret: SecretList,
  userId: string,
  value: string,
): string | null {
  return unsealSecret(authSecret, PAYEE_SECRET_PURPOSE, value, userId);
}

export type PayeeDetails = {
  method: PayeeMethod;
  details: string | null;
  structured: StructuredPayee | null;
  legalName: string | null;
  taxId: string | null;
  /** When it last became another account than before; null while it is the first one given. */
  destinationChangedAt: Date | null;
  updatedAt: Date;
};

function readRow(authSecret: SecretList, row: typeof payeeDetails.$inferSelect): PayeeDetails {
  let tax: { legalName?: unknown; taxId?: unknown } = {};
  if (row.taxEncrypted) {
    try {
      tax = JSON.parse(decryptPayeeDetails(authSecret, row.userId, row.taxEncrypted) ?? "{}");
    } catch {
      tax = {};
    }
  }
  let structured: StructuredPayee | null = null;
  if (row.structuredEncrypted) {
    try {
      const raw = decryptPayeeDetails(authSecret, row.userId, row.structuredEncrypted);
      if (raw) {
        const parsed = structuredPayeeSchema.safeParse(JSON.parse(raw));
        if (parsed.success) structured = parsed.data;
      }
    } catch {
      structured = null;
    }
  }
  return {
    method: row.method,
    details: decryptPayeeDetails(authSecret, row.userId, row.detailsEncrypted),
    structured,
    legalName: typeof tax.legalName === "string" ? tax.legalName : null,
    taxId: typeof tax.taxId === "string" ? tax.taxId : null,
    destinationChangedAt: row.destinationChangedAt,
    updatedAt: row.updatedAt,
  };
}

/** Where the money goes, to tell another account from the same one saved again. */
const destinationOf = (payee: {
  method: PayeeMethod;
  details: string | null;
  structured: StructuredPayee | null;
}) =>
  JSON.stringify([
    payee.method,
    payee.details,
    payee.structured && Object.entries(payee.structured).toSorted(([a], [b]) => (a < b ? -1 : 1)),
  ]);

const maskTail = (value: string) => `••${value.slice(-4)}`;

/** The account as a line to recognize it by, for whoever only has to tell it from another. */
export function maskedPayeeSummary(payee: PayeeDetails): string | null {
  if (payee.structured?.kind === "alipay") return maskedAccount(payee.structured.alipayId);
  // The stored summary of a bank account is masked already.
  if (payee.structured) return payee.details;
  if (payee.method !== "paypal" && payee.method !== "wise") return null;
  return payee.details && maskedAccount(payee.details);
}

function maskedAccount(value: string): string {
  const at = value.lastIndexOf("@");
  return at < 1 ? maskTail(value) : `${value.slice(0, 1)}••${value.slice(at)}`;
}

export function getPayeeDetails(
  db: Database,
  authSecret: SecretList,
  userId: string,
): Promise<PayeeDetails | null> {
  // Once per page load: the portal's onboarding check and its pages both show it.
  return oncePerRequestFor(payeeSlot, userId, async () => {
    const [row] = await db.select().from(payeeDetails).where(eq(payeeDetails.userId, userId));
    return row ? readRow(authSecret, row) : null;
  });
}

const payeeSlot = keyedRequestSlot<PayeeDetails | null>();

/** Details for several accounts at once (payout CSV, partner pages, API payout execution). */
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

/** One account's payout comparison entry for the risk sweep: a key to match on, never the details. */
export type PayeeComparisonEntry = {
  userId: string;
  /** Null when there is nothing safe to compare (`other`, free-text bank/Alipay, too short). */
  comparison: PayoutComparisonKey | null;
  /**
   * True when the stored details could not be read at all (for example after AUTH_SECRET
   * changed without the previous secret): the account counts as unknown, so a sweep must
   * never treat its hints as gone.
   */
  undecryptable: boolean;
};

/**
 * Reads every account's payout details for comparison, in portions ordered by account, handing
 * each portion to `visit` before reading the next. Decryption stays here; callers keep only the
 * comparison keys. Works inside the caller's transaction (the sweep).
 */
export async function forEachPayeeComparison(
  db: Executor,
  authSecret: SecretList,
  visit: (portion: readonly PayeeComparisonEntry[]) => void | Promise<void>,
  portionSize = 500,
): Promise<void> {
  let after: string | undefined;
  for (;;) {
    const rows = await db
      .select()
      .from(payeeDetails)
      .where(after ? gt(payeeDetails.userId, after) : undefined)
      .orderBy(asc(payeeDetails.userId))
      .limit(portionSize);
    if (rows.length === 0) return;
    const entries: PayeeComparisonEntry[] = rows.map((row) => {
      const payee = readRow(authSecret, row);
      const undecryptable =
        payee.details === null || (row.structuredEncrypted !== null && payee.structured === null);
      return {
        userId: row.userId,
        undecryptable,
        comparison: undecryptable
          ? null
          : payoutComparisonKey({
              method: payee.method,
              details: payee.details,
              structured: payee.structured,
            }),
      };
    });
    await visit(entries);
    after = rows.at(-1)?.userId;
    if (!after || rows.length < portionSize) return;
  }
}

/**
 * Binds details that were sealed before they were bound to their account. Runs with the daily
 * maintenance and does nothing once every row is. Returns how many rows it changed.
 */
export async function bindPayeeDetails(db: Database, authSecret: SecretList): Promise<number> {
  const [current] = typeof authSecret === "string" ? [authSecret] : authSecret;
  if (!current) return 0;
  const unbound = await db
    .select({ userId: payeeDetails.userId })
    .from(payeeDetails)
    .where(
      or(
        not(like(payeeDetails.detailsEncrypted, "o1.%")),
        not(like(payeeDetails.structuredEncrypted, "o1.%")),
        not(like(payeeDetails.taxEncrypted, "o1.%")),
      ),
    );
  let bound = 0;
  for (const { userId } of unbound) {
    const changed = await db.transaction(async (tx) => {
      // The partner may be saving new ones right now.
      const [row] = await tx
        .select()
        .from(payeeDetails)
        .where(eq(payeeDetails.userId, userId))
        .for("update");
      if (!row) return false;
      const bind = (value: string | null) => {
        if (value === null || isOwnedSecret(value)) return value;
        const plaintext = decryptPayeeDetails(authSecret, userId, value);
        // Not readable with these secrets: left as it is.
        return plaintext === null ? value : encryptPayeeDetails(current, userId, plaintext);
      };
      const values = {
        detailsEncrypted: bind(row.detailsEncrypted) ?? row.detailsEncrypted,
        structuredEncrypted: bind(row.structuredEncrypted),
        taxEncrypted: bind(row.taxEncrypted),
      };
      if (
        values.detailsEncrypted === row.detailsEncrypted &&
        values.structuredEncrypted === row.structuredEncrypted &&
        values.taxEncrypted === row.taxEncrypted
      ) {
        return false;
      }
      await tx
        .update(payeeDetails)
        .set({ ...values, updatedAt: row.updatedAt })
        .where(eq(payeeDetails.userId, userId));
      return true;
    });
    if (changed) bound++;
  }
  return bound;
}

/**
 * The accounts whose money goes somewhere new since they were last paid, and since when. Someone
 * who got into a partner's account changes this first, so the owner looks at these before paying.
 */
export async function unpaidDestinationChanges(
  db: Database,
  userIds: readonly string[],
): Promise<Map<string, Date>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({ userId: payeeDetails.userId, changedAt: payeeDetails.destinationChangedAt })
    .from(payeeDetails)
    .where(
      and(
        inArray(payeeDetails.userId, [...new Set(userIds)]),
        isNotNull(payeeDetails.destinationChangedAt),
        notExists(
          db
            .select({ id: payouts.id })
            .from(payouts)
            .innerJoin(partners, eq(partners.id, payouts.partnerId))
            .where(
              and(
                eq(partners.userId, payeeDetails.userId),
                inArray(payouts.status, ["submitted", "paid"]),
                sql`coalesce(${payouts.submittedAt}, ${payouts.paidAt}) > ${payeeDetails.destinationChangedAt}`,
              ),
            ),
        ),
      ),
    );
  return new Map(rows.flatMap((row) => (row.changedAt ? [[row.userId, row.changedAt]] : [])));
}

/** Tells the partner their payout method changed, so a change they did not make is noticed. */
export const queuePayeeChangedEmail = (jobs: JobSender, userId: string) =>
  jobs.send(QUEUES.notification, { type: "payee_changed", userId });

/** Saves how an account is paid. Returns whether its money goes somewhere new from now on. */
export async function savePayeeDetails(
  db: Database,
  authSecret: string,
  userId: string,
  input: z.infer<typeof payeeInputSchema>,
  options?: {
    allowedMethods?: readonly PayeeMethod[];
    /** The Admin API token that saved them for the partner. */
    apiToken?: string;
    /** To read the current details, when AUTH_SECRET was changed. */
    previousAuthSecret?: string;
    now?: Date;
  },
): Promise<{ destinationChanged: boolean }> {
  if (options?.allowedMethods && !options.allowedMethods.includes(input.method)) {
    throw new ServiceError(
      "unsupported_payout_method",
      `Payout method "${input.method}" is not enabled for this program`,
      400,
    );
  }
  const structured =
    input.method === "bank_transfer" || input.method === "alipay"
      ? (input.structured ?? null)
      : null;
  const summary = structured ? formatStructuredPayeeSummary(structured) : input.details.trim();
  const legalName =
    input.legalName ||
    (structured?.kind === "alipay"
      ? structured.legalNamePinyin
      : structured?.kind === "bank_transfer"
        ? structured.accountHolderName
        : null);

  const values = {
    method: input.method,
    detailsEncrypted: encryptPayeeDetails(authSecret, userId, summary),
    structuredEncrypted: structured
      ? encryptPayeeDetails(authSecret, userId, JSON.stringify(structured))
      : null,
    taxEncrypted:
      legalName || input.taxId
        ? encryptPayeeDetails(
            authSecret,
            userId,
            JSON.stringify({ legalName: legalName || null, taxId: input.taxId || null }),
          )
        : null,
  };
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(payeeDetails)
      .where(eq(payeeDetails.userId, userId))
      .for("update");
    const current = row && readRow([authSecret, options?.previousAuthSecret], row);
    const destinationChanged =
      !current ||
      destinationOf(current) !==
        destinationOf({ method: input.method, details: summary, structured });
    // Details that replace others are what the owner has to look at; the first ones are not.
    const changedAt =
      current && destinationChanged ? { destinationChangedAt: options?.now ?? new Date() } : {};
    await tx
      .insert(payeeDetails)
      .values({ userId, ...values })
      .onConflictDoUpdate({ target: payeeDetails.userId, set: { ...values, ...changedAt } });
    // The audit log records that details changed, never the details.
    await recordAudit(tx, {
      type: "payee_details.updated",
      actorUserId: userId,
      subjectType: "user",
      subjectId: userId,
      data: {
        method: input.method,
        destinationChanged,
        ...(options?.apiToken ? { apiToken: options.apiToken } : {}),
      },
    });
    return { destinationChanged };
  });
}
