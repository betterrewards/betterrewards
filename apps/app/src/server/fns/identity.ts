import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { readLocale } from "../../i18n/locale.server";
import { pendingSignIn, requireConfirmedUser, requireSession } from "../auth/session.server";
import { getContext } from "../context";
import {
  confirmWithEmailCode,
  confirmWithSecondFactor,
  finishSecondFactor,
  removeSecondFactor,
  renewRecoveryCodes,
  sendConfirmCode,
  startSecondFactor,
} from "../services/second-factor";

// Two-step verification, and confirming it is still the person before money or keys are touched
// (services/second-factor.ts).

const codeInput = z.object({ code: z.string().trim().min(6).max(32) });

const secrets = () => {
  const { env } = getContext();
  return [env.AUTH_SECRET, env.PREVIOUS_AUTH_SECRET];
};

/** Whether this browser signed in and still owes the code from the app. */
export const getPendingSignIn = createServerFn({ method: "GET" }).handler(async () => {
  const pending = await pendingSignIn();
  return pending && { email: pending.email };
});

/** How the person confirms; without an app, this sends them the code. */
export const startConfirmFn = createServerFn({ method: "POST" }).handler(async () => {
  const { user, sessionId, secondFactorEnabled } = await requireSession();
  if (secondFactorEnabled) return { method: "app" as const };
  const { db, mailer, env } = getContext();
  await sendConfirmCode(
    { db, mailer, authSecret: env.AUTH_SECRET, poweredBy: env.POWERED_BY },
    { user, sessionId, locale: readLocale(), now: new Date() },
  );
  return { method: "email" as const, email: user.email };
});

/** The code, on a sign-in that waits for it or to confirm a signed-in session. */
export const confirmFn = createServerFn({ method: "POST" })
  .validator(codeInput)
  .handler(async ({ data }) => {
    const { user, sessionId, secondFactorEnabled } = await requireSession();
    const { db, env } = getContext();
    const input = { userId: user.id, sessionId, code: data.code, now: new Date() };
    return {
      result: secondFactorEnabled
        ? await confirmWithSecondFactor(db, secrets(), input)
        : await confirmWithEmailCode(db, env.AUTH_SECRET, input),
    };
  });

export const startSecondFactorFn = createServerFn({ method: "POST" }).handler(async () => {
  const { user } = await requireConfirmedUser();
  const { db, env } = getContext();
  return startSecondFactor(db, env.AUTH_SECRET, user);
});

export const finishSecondFactorFn = createServerFn({ method: "POST" })
  .validator(codeInput)
  .handler(async ({ data }) => {
    const { user, sessionId } = await requireConfirmedUser();
    return finishSecondFactor(getContext().db, secrets(), {
      userId: user.id,
      sessionId,
      code: data.code,
      now: new Date(),
    });
  });

export const renewRecoveryCodesFn = createServerFn({ method: "POST" }).handler(async () => {
  const { user } = await requireConfirmedUser();
  return { recoveryCodes: await renewRecoveryCodes(getContext().db, user.id) };
});

export const removeSecondFactorFn = createServerFn({ method: "POST" }).handler(async () => {
  const { user } = await requireConfirmedUser();
  await removeSecondFactor(getContext().db, user.id, user.id);
  return { ok: true } as const;
});
