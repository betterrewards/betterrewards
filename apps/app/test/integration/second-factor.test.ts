import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Auth, createAuth, issueSessionCookie } from "~/server/auth/auth";
import { CONFIRMED_FOR_MS, confirmedRecently, signedInFrom } from "~/server/auth/signed-in";
import type { Database } from "~/server/db/index";
import { sessions, userSecondFactors, users, verifications } from "~/server/db/schema/index";
import type { EmailMessage } from "~/server/email/mailer";
import { parseEnv } from "~/server/env";
import {
  confirmWithEmailCode,
  confirmWithSecondFactor,
  finishSecondFactor,
  removeSecondFactor,
  renewRecoveryCodes,
  resetSecondFactor,
  secondFactorStatus,
  sendConfirmCode,
  startSecondFactor,
} from "~/server/services/second-factor";
import { authenticatorCode } from "../helpers/authenticator";
import { seedUser } from "../helpers/factories";
import { createTestDatabase } from "../helpers/test-db";

const SECRET = "x".repeat(32);

const at = (seconds: number) => new Date(Date.UTC(2026, 4, 1, 10) + seconds * 1000);

describe("two-step verification", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let auth: Auth;
  const sent: EmailMessage[] = [];
  const mailer = { send: async (message: EmailMessage) => void sent.push(message) };
  let people = 0;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    const env = parseEnv({
      APP_URL: "http://localhost:3000",
      DATABASE_URL: db.$client.options.connectionString ?? "",
      AUTH_SECRET: SECRET,
      SMTP_HOST: "smtp.example.com",
      EMAIL_FROM: "Rewards <rewards@example.com>",
    });
    auth = createAuth({ db, env, mailer });
  });
  afterAll(async () => {
    await drop();
  });

  /** Signs someone in on another browser, and says how the app sees that session. */
  async function browser(userId: string) {
    const cookie = await issueSessionCookie(auth, userId);
    const look = async () =>
      signedInFrom(
        await auth.api.getSession({ headers: new Headers({ cookie: cookie.split(";")[0] ?? "" }) }),
      );
    const first = await look();
    if (!first) throw new Error("not signed in");
    return { sessionId: first.sessionId, look };
  }

  async function person() {
    people += 1;
    const email = `person${people}@example.com`;
    const id = await seedUser(db, { id: `usr_${people}`, email, role: "admin" });
    return { id, email };
  }

  /** Turned on from one browser at `now`. */
  async function withApp(now: Date) {
    const user = await person();
    const own = await browser(user.id);
    const started = await startSecondFactor(db, SECRET, user);
    const code = (when: Date) => authenticatorCode(started.secret, when);
    const input = { userId: user.id, sessionId: own.sessionId, now };
    const finished = await finishSecondFactor(db, SECRET, { ...input, code: code(now) });
    expect(finished.result).toBe("ok");
    return { user, own, code, recoveryCodes: finished.recoveryCodes };
  }

  it("asks nothing until a first code was entered", async () => {
    const user = await person();
    const own = await browser(user.id);
    await startSecondFactor(db, SECRET, user);
    expect((await own.look())?.pending).toBe(false);
    expect(await secondFactorStatus(db, user.id)).toEqual({ enabled: false });
    const wrong = await finishSecondFactor(db, SECRET, {
      userId: user.id,
      sessionId: own.sessionId,
      code: "000000",
      now: at(0),
    });
    expect(wrong).toEqual({ result: "wrong", recoveryCodes: [] });
    const [row] = await db
      .select()
      .from(userSecondFactors)
      .where(eq(userSecondFactors.userId, user.id));
    expect(row?.confirmedAt).toBeNull();
  });

  it("signs other browsers out, and holds new sign-ins until the code", async () => {
    const user = await person();
    const own = await browser(user.id);
    const other = await browser(user.id);
    const { secret } = await startSecondFactor(db, SECRET, user);
    const code = (now: Date) => authenticatorCode(secret, now);
    await finishSecondFactor(db, SECRET, {
      userId: user.id,
      sessionId: own.sessionId,
      code: code(at(0)),
      now: at(0),
    });
    expect((await own.look())?.pending).toBe(false);
    expect(await other.look()).toBeNull();
    await expect(startSecondFactor(db, SECRET, user)).rejects.toMatchObject({ code: "already_on" });

    const next = await browser(user.id);
    expect((await next.look())?.pending).toBe(true);
    const enter = (text: string, now: Date) =>
      confirmWithSecondFactor(db, SECRET, {
        userId: user.id,
        sessionId: next.sessionId,
        code: text,
        now,
      });
    // The code that turned it on was used.
    expect(await enter(code(at(0)), at(5))).toBe("wrong");
    expect((await next.look())?.pending).toBe(true);
    expect(await enter(code(at(60)), at(60))).toBe("ok");
    expect((await next.look())?.pending).toBe(false);
  });

  it("takes each recovery code once, and none after new ones were made", async () => {
    const { user, own, recoveryCodes } = await withApp(at(0));
    expect(new Set(recoveryCodes).size).toBe(8);
    const enter = (code: string) =>
      confirmWithSecondFactor(db, SECRET, {
        userId: user.id,
        sessionId: own.sessionId,
        code,
        now: at(700),
      });
    const [first = "", second = ""] = recoveryCodes;
    expect(await enter(` ${first.toUpperCase()} `)).toBe("ok");
    expect(await enter(first)).toBe("wrong");
    expect(await secondFactorStatus(db, user.id)).toMatchObject({ recoveryCodesLeft: 7 });
    const renewed = await renewRecoveryCodes(db, user.id);
    expect(await enter(second)).toBe("wrong");
    expect(await enter(renewed[0] ?? "")).toBe("ok");
  });

  it("stops guessing after five tries", async () => {
    const { user, own, code } = await withApp(at(0));
    const enter = (text: string, now: Date) =>
      confirmWithSecondFactor(db, SECRET, {
        userId: user.id,
        sessionId: own.sessionId,
        code: text,
        now,
      });
    for (let i = 0; i < 5; i++) expect(await enter("nope-nope-nope", at(1200))).toBe("wrong");
    expect(await enter(code(at(1200)), at(1200))).toBe("rate_limited");
    expect(await enter(code(at(1800)), at(1800))).toBe("ok");
  });

  it("keeps working through a change of AUTH_SECRET, and then without the previous one", async () => {
    const { user, own, code } = await withApp(at(0));
    const NEW_SECRET = "n".repeat(32);
    const enter = (secrets: string[], now: Date) =>
      confirmWithSecondFactor(db, secrets, {
        userId: user.id,
        sessionId: own.sessionId,
        code: code(now),
        now,
      });
    expect(await enter([NEW_SECRET, SECRET], at(60))).toBe("ok");
    expect(await enter([NEW_SECRET], at(120))).toBe("ok");
    await expect(enter([SECRET], at(180))).rejects.toMatchObject({
      code: "second_factor_unreadable",
    });
  });

  it("is turned off by the person, or from the shell for someone locked out", async () => {
    const { user } = await withApp(at(0));
    await removeSecondFactor(db, user.id, user.id);
    expect((await (await browser(user.id)).look())?.pending).toBe(false);

    const lost = await withApp(at(0));
    expect((await (await browser(lost.user.id)).look())?.pending).toBe(true);
    await resetSecondFactor(db, ` ${lost.user.email.toUpperCase()} `);
    expect((await (await browser(lost.user.id)).look())?.pending).toBe(false);
    await expect(resetSecondFactor(db, "nobody@example.com")).rejects.toMatchObject({
      status: 404,
    });
  });

  it("asks a session to confirm once its sign-in is a while ago, by email without an app", async () => {
    const user = await person();
    const own = await browser(user.id);
    const other = await browser(user.id);
    const now = new Date();
    const fresh = await own.look();
    expect(fresh && confirmedRecently(fresh, now)).toBe(true);
    const old = new Date(now.getTime() - CONFIRMED_FOR_MS - 1000);
    await db.update(sessions).set({ confirmedAt: old }).where(eq(sessions.userId, user.id));
    const stale = await own.look();
    expect(stale && confirmedRecently(stale, now)).toBe(false);

    await sendConfirmCode(
      { db, mailer, authSecret: SECRET },
      { user, sessionId: own.sessionId, locale: "en", now },
    );
    const code = /\d{6}/.exec(sent.at(-1)?.text ?? "")?.[0] ?? "";
    expect(sent.at(-1)?.to).toBe(user.email);
    const [stored] = await db
      .select()
      .from(verifications)
      .where(eq(verifications.identifier, `confirm:${own.sessionId}`));
    expect(stored?.value).not.toContain(code);

    const enter = (sessionId: string, when = now) =>
      confirmWithEmailCode(db, SECRET, { userId: user.id, sessionId, code, now: when });
    // Only on the browser that asked, only for ten minutes, only once.
    expect(await enter(other.sessionId)).toBe("wrong");
    expect(await enter(own.sessionId, new Date(now.getTime() + 11 * 60_000))).toBe("wrong");
    expect(await enter(own.sessionId)).toBe("ok");
    expect(await enter(own.sessionId)).toBe("wrong");
    const again = await own.look();
    expect(again && confirmedRecently(again, now)).toBe(true);
    const untouched = await other.look();
    expect(untouched && confirmedRecently(untouched, now)).toBe(false);
  });

  it("goes with the account", async () => {
    const { user } = await withApp(at(0));
    await db.delete(users).where(eq(users.id, user.id));
    expect(await db.$count(userSecondFactors, eq(userSecondFactors.userId, user.id))).toBe(0);
  });
});
