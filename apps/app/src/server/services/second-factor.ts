import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import { createId } from "@betterrewards/core";
import { and, eq, gt, ne } from "drizzle-orm";
import { base32Encode, matchTotp, totpUri } from "../auth/totp";
import { constantTimeEqual, type SecretList, sealSecret, unsealSecret } from "../crypto";
import type { Database, Executor } from "../db/index";
import { sessions, userSecondFactors, users, verifications } from "../db/schema/index";
import { brandEmail } from "../email/brand";
import type { Mailer } from "../email/mailer";
import { confirmCodeEmail } from "../email/templates";
import { consumeRateLimit, RATE_LIMITS } from "../rate-limit";
import { recordAudit } from "./audit";
import { getBranding } from "./branding";
import { notFound, ServiceError } from "./errors";

// Two-step verification: with an authenticator app set up, a sign-in counts only once a code from
// it was entered on that session (`sessions.second_factor_at`). The same code, or without an app
// one sent by email, confirms it is still the person before money or keys are touched
// (`sessions.confirmed_at`, see requireConfirmedOwner).

const SECRET_PURPOSE = "betterrewards:second-factor";
const RECOVERY_CODES = 8;
export const CONFIRM_CODE_MINUTES = 10;

export type ConfirmResult = "ok" | "wrong" | "rate_limited";

/** Codes are shown in groups and typed as people like. */
const bareCode = (code: string) => code.replaceAll(/[\s-]/g, "").toLowerCase();

const hashRecoveryCode = (userId: string, code: string) =>
  createHash("sha256")
    .update(`${userId}:${bareCode(code)}`)
    .digest("hex");

function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODES }, () => {
    const code = base32Encode(randomBytes(10)).slice(0, 12).toLowerCase();
    return `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
  });
}

export async function secondFactorStatus(db: Database, userId: string) {
  const [row] = await db
    .select({
      confirmedAt: userSecondFactors.confirmedAt,
      recoveryCodes: userSecondFactors.recoveryCodeHashes,
    })
    .from(userSecondFactors)
    .where(eq(userSecondFactors.userId, userId));
  return row?.confirmedAt
    ? {
        enabled: true as const,
        since: row.confirmedAt,
        recoveryCodesLeft: row.recoveryCodes.length,
      }
    : { enabled: false as const };
}

/** A new secret to scan. It asks nothing of anyone until a code from it was entered. */
export async function startSecondFactor(
  db: Database,
  authSecret: string,
  user: { id: string; email: string },
) {
  const secret = randomBytes(20);
  const text = base32Encode(secret);
  const { name } = await getBranding(db);
  const values = {
    secretEncrypted: sealSecret(authSecret, SECRET_PURPOSE, secret.toString("base64url"), user.id),
    lastStep: null,
    recoveryCodeHashes: [],
  };
  await db.transaction(async (tx) => {
    const current = await lockFactor(tx, user.id);
    if (current?.confirmedAt) throw new ServiceError("already_on", "It is already turned on", 409);
    await tx
      .insert(userSecondFactors)
      .values({ userId: user.id, ...values })
      .onConflictDoUpdate({ target: userSecondFactors.userId, set: values });
  });
  return {
    secret: text,
    uri: totpUri({ issuer: name || "Better Rewards", account: user.email, secret: text }),
  };
}

async function lockFactor(tx: Executor, userId: string) {
  const [row] = await tx
    .select()
    .from(userSecondFactors)
    .where(eq(userSecondFactors.userId, userId))
    .for("update");
  return row;
}

function openSecret(secrets: SecretList, row: typeof userSecondFactors.$inferSelect): Buffer {
  const secret = unsealSecret(secrets, SECRET_PURPOSE, row.secretEncrypted, row.userId);
  if (secret === null) {
    throw new ServiceError(
      "second_factor_unreadable",
      "This server's AUTH_SECRET was changed. Whoever runs it can turn two-step verification off with reset-two-step.",
      500,
    );
  }
  return Buffer.from(secret, "base64url");
}

/**
 * Turns it on with a first code, which proves the app has the secret. Signs the account's other
 * sessions out: they never entered one. Returns the recovery codes, readable only this once.
 */
export async function finishSecondFactor(
  db: Database,
  secrets: SecretList,
  input: { userId: string; sessionId: string; code: string; now: Date },
): Promise<{ result: ConfirmResult; recoveryCodes: string[] }> {
  const limit = await consumeRateLimit(db, RATE_LIMITS.confirmCode, input.userId, input.now);
  if (!limit.allowed) return { result: "rate_limited", recoveryCodes: [] };
  return db.transaction(async (tx) => {
    const row = await lockFactor(tx, input.userId);
    if (!row) throw notFound("Setup");
    if (row.confirmedAt) throw new ServiceError("already_on", "It is already turned on", 409);
    const step = matchTotp(openSecret(secrets, row), bareCode(input.code), input.now, null);
    if (step === null) return { result: "wrong" as const, recoveryCodes: [] };
    const recoveryCodes = newRecoveryCodes();
    await tx
      .update(userSecondFactors)
      .set({
        confirmedAt: input.now,
        lastStep: step,
        recoveryCodeHashes: recoveryCodes.map((code) => hashRecoveryCode(input.userId, code)),
      })
      .where(eq(userSecondFactors.userId, input.userId));
    await tx.update(users).set({ secondFactorEnabled: true }).where(eq(users.id, input.userId));
    await tx
      .delete(sessions)
      .where(and(eq(sessions.userId, input.userId), ne(sessions.id, input.sessionId)));
    await tx
      .update(sessions)
      .set({ secondFactorAt: input.now, confirmedAt: input.now })
      .where(eq(sessions.id, input.sessionId));
    await recordAudit(tx, {
      type: "second_factor.enabled",
      actorUserId: input.userId,
      subjectType: "user",
      subjectId: input.userId,
    });
    return { result: "ok" as const, recoveryCodes };
  });
}

/** Checks a code from the app, or uses up a recovery code, and marks the session. */
export async function confirmWithSecondFactor(
  db: Database,
  secrets: SecretList,
  input: { userId: string; sessionId: string; code: string; now: Date },
): Promise<ConfirmResult> {
  const limit = await consumeRateLimit(db, RATE_LIMITS.confirmCode, input.userId, input.now);
  if (!limit.allowed) return "rate_limited";
  return db.transaction(async (tx) => {
    const row = await lockFactor(tx, input.userId);
    if (!row?.confirmedAt) return "wrong";
    const code = bareCode(input.code);
    if (/^\d{6}$/.test(code)) {
      const secret = openSecret(secrets, row);
      const step = matchTotp(secret, code, input.now, row.lastStep);
      if (step === null) return "wrong";
      const [current] = typeof secrets === "string" ? [secrets] : secrets;
      await tx
        .update(userSecondFactors)
        .set({
          lastStep: step,
          // Sealed with today's AUTH_SECRET, so the previous one can go after a rotation.
          ...(current
            ? {
                secretEncrypted: sealSecret(
                  current,
                  SECRET_PURPOSE,
                  secret.toString("base64url"),
                  row.userId,
                ),
              }
            : {}),
        })
        .where(eq(userSecondFactors.userId, input.userId));
    } else {
      const hash = hashRecoveryCode(input.userId, code);
      if (!row.recoveryCodeHashes.includes(hash)) return "wrong";
      const left = row.recoveryCodeHashes.filter((value) => value !== hash);
      await tx
        .update(userSecondFactors)
        .set({ recoveryCodeHashes: left })
        .where(eq(userSecondFactors.userId, input.userId));
      await recordAudit(tx, {
        type: "second_factor.recovery_code_used",
        actorUserId: input.userId,
        subjectType: "user",
        subjectId: input.userId,
        data: { left: left.length },
      });
    }
    await tx
      .update(sessions)
      .set({ secondFactorAt: input.now, confirmedAt: input.now })
      .where(eq(sessions.id, input.sessionId));
    return "ok";
  });
}

export async function renewRecoveryCodes(db: Database, userId: string): Promise<string[]> {
  const recoveryCodes = newRecoveryCodes();
  await db.transaction(async (tx) => {
    const row = await lockFactor(tx, userId);
    if (!row?.confirmedAt) throw notFound("Two-step verification");
    await tx
      .update(userSecondFactors)
      .set({ recoveryCodeHashes: recoveryCodes.map((code) => hashRecoveryCode(userId, code)) })
      .where(eq(userSecondFactors.userId, userId));
    await recordAudit(tx, {
      type: "second_factor.recovery_codes_renewed",
      actorUserId: userId,
      subjectType: "user",
      subjectId: userId,
    });
  });
  return recoveryCodes;
}

export async function removeSecondFactor(
  db: Database,
  userId: string,
  actorUserId: string | null,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(userSecondFactors).where(eq(userSecondFactors.userId, userId));
    await tx.update(users).set({ secondFactorEnabled: false }).where(eq(users.id, userId));
    await recordAudit(tx, {
      type: "second_factor.disabled",
      actorUserId,
      subjectType: "user",
      subjectId: userId,
    });
  });
}

/** For someone who lost both the app and the recovery codes: from the shell only. */
export async function resetSecondFactor(db: Database, email: string): Promise<{ email: string }> {
  const [user] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.email, email.trim().toLowerCase()));
  if (!user) throw notFound("Account");
  await removeSecondFactor(db, user.id, null);
  return { email: user.email };
}

// --- Codes by email, for accounts without an app ------------------------------------------------

/** Bound to the session that asked: a code read out to someone else does nothing for them. */
const emailCodeKey = (sessionId: string) => `confirm:${sessionId}`;

const hashEmailCode = (authSecret: string, sessionId: string, code: string) =>
  createHmac("sha256", authSecret).update(`confirm:${sessionId}:${code}`).digest("hex");

export async function sendConfirmCode(
  deps: { db: Database; mailer: Mailer; authSecret: string; poweredBy?: boolean },
  input: { user: { id: string; email: string }; sessionId: string; locale: "en" | "zh"; now: Date },
): Promise<void> {
  const { db } = deps;
  const limit = await consumeRateLimit(db, RATE_LIMITS.confirmEmail, input.user.id, input.now);
  if (!limit.allowed) {
    throw new ServiceError("rate_limited", "Too many codes were sent. Try again in an hour.", 429);
  }
  const code = String(randomInt(1_000_000)).padStart(6, "0");
  const identifier = emailCodeKey(input.sessionId);
  await db.transaction(async (tx) => {
    await tx.delete(verifications).where(eq(verifications.identifier, identifier));
    await tx.insert(verifications).values({
      id: createId("ver"),
      identifier,
      value: hashEmailCode(deps.authSecret, input.sessionId, code),
      expiresAt: new Date(input.now.getTime() + CONFIRM_CODE_MINUTES * 60_000),
    });
  });
  const brand = await getBranding(db);
  await deps.mailer.send(
    brandEmail(
      confirmCodeEmail({
        to: input.user.email,
        code,
        expiresInMinutes: CONFIRM_CODE_MINUTES,
        locale: input.locale,
      }),
      { ...brand, poweredBy: deps.poweredBy },
    ),
  );
}

export async function confirmWithEmailCode(
  db: Database,
  authSecret: string,
  input: { userId: string; sessionId: string; code: string; now: Date },
): Promise<ConfirmResult> {
  const limit = await consumeRateLimit(db, RATE_LIMITS.confirmCode, input.userId, input.now);
  if (!limit.allowed) return "rate_limited";
  const identifier = emailCodeKey(input.sessionId);
  const [sent] = await db
    .select({ value: verifications.value })
    .from(verifications)
    .where(and(eq(verifications.identifier, identifier), gt(verifications.expiresAt, input.now)));
  const given = hashEmailCode(authSecret, input.sessionId, bareCode(input.code));
  if (!sent || !constantTimeEqual(sent.value, given)) return "wrong";
  await db.delete(verifications).where(eq(verifications.identifier, identifier));
  await db.update(sessions).set({ confirmedAt: input.now }).where(eq(sessions.id, input.sessionId));
  return "ok";
}
