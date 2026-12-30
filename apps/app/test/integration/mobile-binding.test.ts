import { CLICK_ENV } from "../helpers/clicks";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  bindMobileAttributionToken,
  findAccountBinding,
  identifyAccount,
  MAX_USERS_PER_CLICK,
  verifyAndBindConversionAttribution,
} from "~/server/billing/mobile-attribution";
import type { Database } from "~/server/db/index";
import { mobileAttributionTokens, partners, referredUsers } from "~/server/db/schema/index";
import { analyticsReport } from "~/server/services/analytics";
import { installCheckClickId } from "~/server/services/install";
import { findActiveCode, recordClick, recordCodeAttribution } from "~/server/tracking/clicks";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { createTestDatabase } from "../helpers/test-db";

const NOW = new Date("2026-03-01T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ACCOUNT = "app_user_42";

/**
 * `POST /api/track/identify`, the click and the code routes bind an app's user id to a click without
 * authentication, so the instance decides which click an account keeps.
 */
describe("binding an app account to a click", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let lastClickProgram: string;
  let firstClickProgram: string;

  beforeAll(async () => {
    const setup = await createTestDatabase();
    db = setup.db;
    drop = setup.drop;
    await seedUser(db);
    lastClickProgram = await createProgramForTest(db, { name: "Last", attributionWindowDays: 30 });
    firstClickProgram = await createProgramForTest(db, {
      name: "First",
      attributionWindowDays: 30,
      attributionModel: "first_click",
    });
    for (const [name, programId] of [
      ["ada", lastClickProgram],
      ["grace", lastClickProgram],
      ["linus", firstClickProgram],
      ["ken", firstClickProgram],
    ] as const) {
      await createPartnerForTest(db, programId, { name, email: `${name}@example.com` });
    }
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    await db.delete(mobileAttributionTokens);
    await db.delete(referredUsers);
  });

  async function linkClick(code: string, occurredAt: Date): Promise<string> {
    const active = await findActiveCode(db, code);
    expect(active).not.toBeNull();
    return recordClick(
      { db, env: CLICK_ENV },
      {
        code: active!,
        source: "short_link",
        landingUrl: `https://go.example.com/${code}`,
        userAgent: "App/1.0 Android",
        occurredAt,
      },
    );
  }

  async function enteredCode(code: string, occurredAt: Date): Promise<string> {
    const active = await findActiveCode(db, code);
    expect(active).not.toBeNull();
    return recordCodeAttribution(db, {
      code: active!,
      occurredAt,
    });
  }

  const bind = (clickId: string, now = NOW) =>
    bindMobileAttributionToken(db, {
      env: CLICK_ENV,
      platform: "android",
      externalAccountId: ACCOUNT,
      clickId,
      now,
    });

  async function boundClick(): Promise<string | undefined> {
    const [row] = await db
      .select({ clickId: mobileAttributionTokens.clickId })
      .from(mobileAttributionTokens)
      .where(
        and(
          eq(mobileAttributionTokens.platform, "android"),
          eq(mobileAttributionTokens.externalAccountId, ACCOUNT),
        ),
      );
    return row?.clickId;
  }

  it("moves to a newer click, but an older click never takes over", async () => {
    const older = await linkClick("ada", new Date(NOW.getTime() - 2 * HOUR));
    const newer = await linkClick("grace", new Date(NOW.getTime() - HOUR));

    expect(await bind(older)).toEqual({ ok: true, bound: true });
    expect(await bind(newer)).toEqual({ ok: true, bound: true });
    expect(await boundClick()).toBe(newer);

    // A binding retried late from another device, or a replayed id, leaves the newer click.
    expect(await bind(older)).toEqual({ ok: true, bound: false });
    expect(await boundClick()).toBe(newer);
    // Binding the same click again is fine.
    expect(await bind(newer)).toEqual({ ok: true, bound: true });
  });

  it("keeps the time of the first binding when the same click is bound again", async () => {
    const click = await linkClick("ada", new Date(NOW.getTime() - HOUR));
    const newer = await linkClick("grace", NOW);
    await bind(click);
    const first = await findAccountBinding(db, [ACCOUNT]);

    // Another visit, and a sign-in on another platform: purchases since the first still count.
    expect(await bind(click)).toEqual({ ok: true, bound: true });
    await bindMobileAttributionToken(db, {
      env: CLICK_ENV,
      platform: "web",
      externalAccountId: ACCOUNT,
      clickId: click,
      now: NOW,
    });
    expect(await findAccountBinding(db, [ACCOUNT])).toEqual(first);

    await bind(newer);
    const moved = await findAccountBinding(db, [ACCOUNT]);
    expect(moved?.clickId).toBe(newer);
    expect(moved!.boundAt.getTime()).toBeGreaterThan(first!.boundAt.getTime());
  });

  it("keeps a first click for its window, unless the user enters a code", async () => {
    const first = await linkClick("linus", new Date(NOW.getTime() - 2 * DAY));
    const later = await linkClick("ken", new Date(NOW.getTime() - DAY));

    expect(await bind(first)).toEqual({ ok: true, bound: true });
    expect(await bind(later)).toEqual({ ok: true, bound: false });
    expect(await boundClick()).toBe(first);

    const code = await enteredCode("ken", new Date(NOW.getTime() - HOUR));
    expect(await bind(code)).toEqual({ ok: true, bound: true });
    expect(await boundClick()).toBe(code);
  });

  it("lets a later click take over once the first click's window has passed", async () => {
    const first = await linkClick("linus", new Date(NOW.getTime() - 40 * DAY));
    const later = await linkClick("ken", new Date(NOW.getTime() - DAY));

    expect(await bind(first, new Date(NOW.getTime() - 39 * DAY))).toEqual({
      ok: true,
      bound: true,
    });
    expect(await bind(later)).toEqual({ ok: true, bound: true });
    expect(await boundClick()).toBe(later);
  });

  it("finds the account whichever platform bound it, ignoring case", async () => {
    const click = await linkClick("ada", new Date(NOW.getTime() - HOUR));
    const userUuid = "7F4E3D2C-1B0A-4F9E-8D7C-6B5A4F3E2D1C";
    await bindMobileAttributionToken(db, {
      env: CLICK_ENV,
      platform: "android",
      externalAccountId: userUuid,
      clickId: click,
      now: NOW,
    });

    expect(await findAccountBinding(db, [userUuid.toLowerCase()])).toMatchObject({
      clickId: click,
    });
    expect(await findAccountBinding(db, [` ${userUuid} `])).toMatchObject({ clickId: click });
    expect(await findAccountBinding(db, ["someone-else"])).toBeNull();
    expect(await findAccountBinding(db, [])).toBeNull();
  });

  it("applies the binding rules across platforms", async () => {
    const first = await linkClick("linus", new Date(NOW.getTime() - 2 * DAY));
    const later = await linkClick("ken", new Date(NOW.getTime() - DAY));
    const userUuid = "8A5F4E3D-2C1B-4A0F-9E8D-7C6B5A4F3E2D";
    const bindOn = (platform: "ios" | "android", clickId: string) =>
      bindMobileAttributionToken(db, {
        env: CLICK_ENV,
        platform,
        externalAccountId: userUuid,
        clickId,
        now: NOW,
      });

    // First click on the iPhone holds; a later link opened on Android does not take over.
    expect(await bindOn("ios", first)).toEqual({ ok: true, bound: true });
    expect(await bindOn("android", later)).toEqual({ ok: true, bound: false });
    expect(await findAccountBinding(db, [userUuid])).toMatchObject({ clickId: first });

    // A code entered on Android replaces it, for purchases on both platforms.
    const code = await enteredCode("ken", new Date(NOW.getTime() - HOUR));
    expect(await bindOn("android", code)).toEqual({ ok: true, bound: true });
    expect(await findAccountBinding(db, [userUuid.toLowerCase()])).toMatchObject({ clickId: code });
  });

  it("keeps the newer click when two bindings arrive at once, on either platform", async () => {
    const older = await linkClick("ada", new Date(NOW.getTime() - 2 * HOUR));
    const newer = await linkClick("grace", new Date(NOW.getTime() - HOUR));
    for (let round = 0; round < 10; round += 1) {
      await db.delete(mobileAttributionTokens);
      const [first, second] = round % 2 === 0 ? [older, newer] : [newer, older];
      await Promise.all([
        bindMobileAttributionToken(db, {
          env: CLICK_ENV,
          platform: "ios",
          externalAccountId: ACCOUNT,
          clickId: first,
          now: NOW,
        }),
        bindMobileAttributionToken(db, {
          env: CLICK_ENV,
          platform: "android",
          externalAccountId: ACCOUNT,
          clickId: second,
          now: NOW,
        }),
      ]);
      expect((await findAccountBinding(db, [ACCOUNT]))?.clickId).toBe(newer);
    }
  });

  it("a verified purchase's click does not take over an account bound on the other platform", async () => {
    const older = await linkClick("ada", new Date(NOW.getTime() - 2 * HOUR));
    const newer = await linkClick("grace", new Date(NOW.getTime() - HOUR));
    await bind(newer);
    const attributed = await verifyAndBindConversionAttribution(db, {
      env: CLICK_ENV,
      platform: "ios",
      verifiedExternalAccountId: ACCOUNT,
      claimedExternalAccountId: ACCOUNT,
      attributionId: older,
      purchasedAt: NOW,
    });
    // The purchase itself is attributed as the app asked; the account stays bound to its click.
    expect(attributed).toBe(older);
    expect((await findAccountBinding(db, [ACCOUNT]))?.clickId).toBe(newer);
  });

  const identify = (clickId: string, input: { account?: string; signup?: boolean } = {}) =>
    identifyAccount(db, {
      platform: "web",
      externalAccountId: input.account ?? ACCOUNT,
      clickId,
      env: CLICK_ENV,
      now: NOW,
      signup: input.signup,
    });

  async function counted() {
    const rows = await db
      .select({
        partner: partners.name,
        account: referredUsers.accountKey,
        signedUp: referredUsers.signedUpAt,
      })
      .from(referredUsers)
      .innerJoin(partners, eq(partners.id, referredUsers.partnerId));
    return rows
      .map((row) => ({
        partner: row.partner,
        account: row.account,
        signedUp: row.signedUp !== null,
      }))
      .toSorted((a, b) => `${a.partner}${a.account}`.localeCompare(`${b.partner}${b.account}`));
  }

  it("counts a user once per partner, and their sign-up when the app says so", async () => {
    const click = await linkClick("ada", new Date(NOW.getTime() - HOUR));

    expect(await identify(click, { account: "App_User_42" })).toEqual({ ok: true, bound: true });
    expect(await identify(click)).toEqual({ ok: true, bound: true });
    expect(await counted()).toEqual([{ partner: "ada", account: ACCOUNT, signedUp: false }]);

    await identify(click, { signup: true });
    const [first] = await db.select({ at: referredUsers.signedUpAt }).from(referredUsers);
    await identify(click, { signup: true });
    const [again] = await db.select({ at: referredUsers.signedUpAt }).from(referredUsers);
    expect(await counted()).toEqual([{ partner: "ada", account: ACCOUNT, signedUp: true }]);
    // The first sign-up stands.
    expect(again?.at).toEqual(first?.at);
  });

  it("counts the user for the partner the account stays with", async () => {
    // First-click: a later link leaves the account, and its sign-up, with the first partner.
    const first = await linkClick("linus", new Date(NOW.getTime() - 2 * DAY));
    const later = await linkClick("ken", new Date(NOW.getTime() - DAY));
    await identify(first);
    expect(await identify(later, { signup: true })).toEqual({ ok: true, bound: false });
    expect(await counted()).toEqual([{ partner: "linus", account: ACCOUNT, signedUp: true }]);

    // Last-click: a newer link brings the user to its partner too, who counts them as well.
    const newer = await linkClick("grace", new Date(NOW.getTime() - HOUR));
    const older = await linkClick("ada", new Date(NOW.getTime() - 2 * HOUR));
    await identify(older, { account: "someone" });
    await identify(newer, { account: "someone" });
    expect((await counted()).filter((row) => row.account === "someone")).toEqual([
      { partner: "ada", account: "someone", signedUp: false },
      { partner: "grace", account: "someone", signedUp: false },
    ]);
  });

  it(`counts at most ${MAX_USERS_PER_CLICK} users for one click, and binds them all`, async () => {
    const click = await linkClick("ada", new Date(NOW.getTime() - HOUR));
    const accounts = ["u1", "u2", "u3", "u4", "u5"];
    for (const account of accounts) {
      expect(await identify(click, { account })).toEqual({ ok: true, bound: true });
    }
    expect(await counted()).toHaveLength(MAX_USERS_PER_CLICK);
    for (const account of accounts) {
      expect((await findAccountBinding(db, [account]))?.clickId).toBe(click);
    }
  });

  it("counts no one for the install check", async () => {
    expect(await identify(installCheckClickId(CLICK_ENV.AUTH_SECRET), { signup: true })).toEqual({
      ok: true,
      bound: true,
    });
    expect(await counted()).toEqual([]);
  });

  it("reports users and sign-ups in Analytics", async () => {
    const click = await linkClick("grace", new Date(NOW.getTime() - HOUR));
    await identify(click, { account: "signed-up", signup: true });
    await identify(click, { account: "signed-in" });
    const [grace] = await db
      .select({ id: partners.id })
      .from(partners)
      .where(eq(partners.name, "grace"));

    const report = await analyticsReport(db, {
      days: 7,
      now: new Date(Date.now() + 1000),
      partnerIds: [grace!.id],
    });
    expect(report.totals).toMatchObject({ users: 2, signups: 1 });
    expect(report.byPartner[0]).toMatchObject({ name: "grace", users: 2, signups: 1 });

    const longAgo = await analyticsReport(db, {
      days: 7,
      now: new Date(Date.now() - 30 * DAY),
      partnerIds: [grace!.id],
    });
    expect(longAgo.totals).toMatchObject({ users: 0, signups: 0 });
  });

  it("refuses a click the instance never issued", async () => {
    expect(await bind("clk_00000000000000000000000000000000")).toEqual({
      ok: false,
      reason: "unknown_click",
    });
  });
});
