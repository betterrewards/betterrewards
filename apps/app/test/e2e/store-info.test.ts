import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { programs, users } from "~/server/db/schema/index";
import { saveAppLinkSettings } from "~/server/services/app-links";
import { createProgram, updateProgram } from "~/server/services/programs";
import { getAppStoreListing, syncAppStoreListing } from "~/server/services/store-info";
import { createTestDatabase, hasTestDatabase } from "../helpers/test-db";

const now = () => new Date("2026-12-06T12:00:00Z");

const TERMS = {
  name: "Acme Partners",
  destinationUrl: "https://acme.example.com/pricing",
  rate: { type: "percent" as const, bps: 2000 },
  duration: { kind: "first_payment" as const },
  holdDays: 30,
  attributionWindowDays: 60,
  discount: null,
  eligibleStripeProductIds: [],
};

const APP = {
  iosTeamId: null,
  iosBundleId: null,
  appStoreId: "1234567890",
  androidPackageName: "com.acme.app",
  androidCertFingerprints: [],
  appUrlScheme: null,
};

/** The public App Store lookup for a fictional app. */
const appStore: typeof fetch = async (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  expect(url).toMatch(/^https:\/\/itunes\.apple\.com\/lookup\?id=1234567890&country=us/);
  return Response.json({
    results: [
      {
        trackName: "Acme: Habit Tracker",
        sellerName: "Acme Inc.",
        primaryGenreName: "Health & Fitness",
        artworkUrl512: "https://is1-ssl.mzstatic.com/i.png",
        averageUserRating: 4.8,
        userRatingCount: 1200,
        screenshotUrls: ["https://is1-ssl.mzstatic.com/1.png"],
      },
    ],
  });
};

describe.skipIf(!hasTestDatabase)("App Store listing and program discounts", () => {
  let db: Database;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    await db
      .insert(users)
      .values({ id: "usr_o", email: "owner@acme.test", name: "Owner", role: "owner" });
  });
  afterAll(async () => {
    await drop();
  });

  it("reads the App Store listing, and records why it could not be read", async () => {
    expect(await getAppStoreListing(db)).toBeNull();
    // No App Store ID: nothing is fetched.
    const none = await syncAppStoreListing({
      db,
      fetch: () => Promise.reject(new Error("not called")),
      now,
    });
    expect(none).toEqual({ listing: null, error: null, syncedAt: now().toISOString() });

    await saveAppLinkSettings(db, { values: APP, actorUserId: "usr_o" });
    const read = await syncAppStoreListing({ db, fetch: appStore, now });
    expect(read).toEqual({
      listing: {
        name: "Acme: Habit Tracker",
        developer: "Acme Inc.",
        category: "Health & Fitness",
        iconUrl: "https://is1-ssl.mzstatic.com/i.png",
        rating: 4.8,
        ratingCount: 1200,
        screenshots: ["https://is1-ssl.mzstatic.com/1.png"],
      },
      error: null,
      syncedAt: now().toISOString(),
    });
    expect(await getAppStoreListing(db)).toEqual(read);

    // A store that fails is recorded, not thrown.
    const failing = await syncAppStoreListing({
      db,
      fetch: async () => new Response(null, { status: 503 }),
      now,
    });
    expect(failing.listing).toBeNull();
    expect(failing.error?.code).toBe("lookup_failed");
  });

  it("keeps a customer discount without Stripe, editable until it is a Stripe coupon", async () => {
    const discount = { bps: 2000, duration: "repeating" as const, months: 3 };
    const programId = await createProgram(db, null, { ...TERMS, discount }, "usr_o");
    const read = async () =>
      (await db.select().from(programs).where(eq(programs.id, programId)))[0];
    expect(await read()).toMatchObject({
      discountBps: 2000,
      couponDuration: "repeating",
      couponDurationMonths: 3,
      stripeCouponId: null,
    });

    await updateProgram(
      db,
      programId,
      { ...TERMS, discount: { bps: 1500, duration: "once", months: null } },
      "usr_o",
    );
    expect(await read()).toMatchObject({ discountBps: 1500, couponDuration: "once" });
    // Omitted: unchanged.
    const { discount: _omit, ...withoutDiscount } = TERMS;
    await updateProgram(db, programId, withoutDiscount, "usr_o");
    expect((await read())?.discountBps).toBe(1500);
    await updateProgram(db, programId, { ...TERMS, discount: null }, "usr_o");
    expect((await read())?.discountBps).toBeNull();

    // Once it is a Stripe coupon, the terms cannot change.
    await db
      .update(programs)
      .set({ discountBps: 1000, couponDuration: "once", stripeCouponId: "co_test" })
      .where(eq(programs.id, programId));
    await updateProgram(
      db,
      programId,
      { ...TERMS, discount: { bps: 3000, duration: "forever", months: null } },
      "usr_o",
    );
    expect(await read()).toMatchObject({ discountBps: 1000, couponDuration: "once" });
  });
});
