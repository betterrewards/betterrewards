import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  bindMobileAttributionToken,
  findAccountBinding,
} from "~/server/billing/mobile-attribution";
import type { Database } from "~/server/db/index";
import { mobileAttributionTokens } from "~/server/db/schema/index";
import { findActiveCode, recordClick, recordCodeAttribution } from "~/server/tracking/clicks";
import { createPartnerForTest, createProgramForTest, seedUser } from "../helpers/factories";
import { createTestDatabase } from "../helpers/test-db";

const AUTH_SECRET = "test-secret-at-least-32-characters-long!!";
const NOW = new Date("2026-03-01T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ACCOUNT = "app_user_42";

let visitor = 0;
/** A different visitor per click, so no click is folded into an earlier one. */
const nextIp = () => `203.0.113.${++visitor}`;

/**
 * `POST /api/track/bind`, the click and the code routes bind an app's user id to a click without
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
  });

  async function linkClick(code: string, occurredAt: Date): Promise<string> {
    const active = await findActiveCode(db, code);
    expect(active).not.toBeNull();
    return recordClick(db, {
      code: active!,
      source: "short_link",
      landingUrl: `https://go.example.com/${code}`,
      userAgent: "App/1.0 Android",
      ip: nextIp(),
      authSecret: AUTH_SECRET,
      occurredAt,
    });
  }

  async function enteredCode(code: string, occurredAt: Date): Promise<string> {
    const active = await findActiveCode(db, code);
    expect(active).not.toBeNull();
    return recordCodeAttribution(db, {
      code: active!,
      ip: nextIp(),
      authSecret: AUTH_SECRET,
      occurredAt,
    });
  }

  const bind = (clickId: string, now = NOW) =>
    bindMobileAttributionToken(db, {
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
      bindMobileAttributionToken(db, { platform, externalAccountId: userUuid, clickId, now: NOW });

    // First click on the iPhone holds; a later link opened on Android does not take over.
    expect(await bindOn("ios", first)).toEqual({ ok: true, bound: true });
    expect(await bindOn("android", later)).toEqual({ ok: true, bound: false });
    expect(await findAccountBinding(db, [userUuid])).toMatchObject({ clickId: first });

    // A code entered on Android replaces it, for purchases on both platforms.
    const code = await enteredCode("ken", new Date(NOW.getTime() - HOUR));
    expect(await bindOn("android", code)).toEqual({ ok: true, bound: true });
    expect(await findAccountBinding(db, [userUuid.toLowerCase()])).toMatchObject({ clickId: code });
  });

  it("refuses a click the instance never issued", async () => {
    expect(await bind("clk_00000000000000000000000000000000")).toEqual({
      ok: false,
      reason: "unknown_click",
    });
  });
});
