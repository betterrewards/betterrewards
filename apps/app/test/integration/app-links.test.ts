import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "~/server/context";
import type { Database } from "~/server/db/index";
import {
  auditEvents,
  clicks,
  programs,
  referralCodes,
  settings,
  storeProducts,
  users,
} from "~/server/db/schema/index";
import { getAppLinkSettings, saveAppLinkSettings } from "~/server/services/app-links";
import { updateProgram } from "~/server/services/programs";
import { handleTrackingHost } from "~/server/tracking/redirect";
import { createTestDatabase } from "../helpers/test-db";
import { createPartnerForTest, createProgramForTest, programInput } from "../helpers/factories";

const FINGERPRINT =
  "14:6D:E9:83:C5:73:06:50:D8:EE:B9:95:2F:34:FC:64:16:A0:83:42:E6:1D:BE:A8:8A:04:96:B2:3F:CF:44:E5";

const UA = {
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  androidChrome:
    "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidWebView:
    "Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36",
  desktop:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  bot: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
};

const TERMS = programInput({
  name: "Acme Partners",
  destinationUrl: "https://acme.example.com/pricing",
  duration: { kind: "first_payment" },
  attributionWindowDays: 60,
  webProductIds: [],
});

const APP = {
  iosTeamId: "ABCDE12345",
  iosBundleId: "com.acme.app",
  appStoreId: "https://apps.apple.com/us/app/acme/id1234567890",
  androidPackageName: "com.acme.app",
  androidCertFingerprints: [FINGERPRINT.toLowerCase()],
  appUrlScheme: "acme",
};

describe("short links for the owner's app", () => {
  let db: Database;
  let drop: () => Promise<void>;
  let ctx: AppContext;
  let programId: string;
  let code: string;

  const get = (path: string, headers: Record<string, string> = {}) =>
    handleTrackingHost(
      new Request(`https://go.example.com${path}`, {
        headers: { host: "go.example.com", ...headers },
      }),
      ctx,
      "203.0.113.9",
    ).then((response) => {
      if (!response) throw new Error("not handled by the tracking host");
      return response;
    });
  const tap = (userAgent: string, extra: Record<string, string> = {}) =>
    get(`/${code}`, { "user-agent": userAgent, ...extra });
  const storeLink = async (userAgent: string) => {
    const response = await tap(userAgent);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('src="/_br/badges/googlePlayEn"');
    return (/<a class="store" id="store" href="([^"]+)"/.exec(html)?.[1] ?? "").replaceAll(
      "&amp;",
      "&",
    );
  };
  const clickCount = async () =>
    (await db.select({ id: clicks.id }).from(clicks).where(eq(clicks.code, code))).length;

  beforeAll(async () => {
    ({ db, drop } = await createTestDatabase());
    ctx = {
      db,
      env: {
        APP_URL: "https://rewards.example.com",
        TRACKING_DOMAIN: "go.example.com",
        AUTH_SECRET: "s".repeat(32),
        TRUST_PROXY: false,
        TRUST_PROXY_HOPS: 1,
      },
    } as unknown as AppContext;
    await db
      .insert(users)
      .values({ id: "usr_o", email: "owner@acme.test", name: "Owner", role: "owner" });
    await db.update(settings).set({ businessName: "Acme" }).where(eq(settings.id, 1));
    programId = await createProgramForTest(db, TERMS, { actorUserId: "usr_o" });
    const partnerId = await createPartnerForTest(
      db,
      programId,
      { name: "Ada Reviews", email: "ada@example.com" },
      { actorUserId: "usr_o" },
    );
    const [row] = await db
      .select()
      .from(referralCodes)
      .where(eq(referralCodes.partnerId, partnerId));
    code = row!.code;
  });
  afterAll(async () => {
    await drop();
  });

  const saveApp = () => saveAppLinkSettings(db, { values: APP, actorUserId: "usr_o" });

  // The app identifiers live on the settings singleton: reset them per test so no
  // test depends on another test having (or not having) saved them first.
  beforeEach(async () => {
    await db
      .update(settings)
      .set({
        iosTeamId: null,
        iosBundleId: null,
        appStoreId: null,
        androidPackageName: null,
        androidCertFingerprints: [],
        appUrlScheme: null,
      })
      .where(eq(settings.id, 1));
    await db.update(settings).set({ appStoreListing: null }).where(eq(settings.id, 1));
    await db
      .update(programs)
      .set({ discountBps: null, couponDuration: null, couponDurationMonths: null })
      .where(eq(programs.id, programId));
  });

  it("sends everyone to the website until the app is set up", async () => {
    expect((await get("/.well-known/apple-app-site-association")).status).toBe(404);
    expect((await get("/.well-known/assetlinks.json")).status).toBe(404);
    for (const userAgent of [UA.iphone, UA.androidChrome, UA.desktop]) {
      const response = await tap(userAgent);
      expect(response.status).toBe(302);
      expect(new URL(response.headers.get("location")!).origin).toBe("https://acme.example.com");
    }
    // New programs send phones to the app once it is set up.
    const [program] = await db.select().from(programs).where(eq(programs.id, programId));
    expect(program?.appLinks).toBe(true);
  });

  it("saves the app's identifiers, normalized, and audits the change", async () => {
    await expect(
      saveAppLinkSettings(db, {
        values: { ...APP, iosBundleId: null },
        actorUserId: "usr_o",
      }),
    ).rejects.toMatchObject({ code: "ios_incomplete" });
    expect(await getAppLinkSettings(db)).toMatchObject({ iosTeamId: null });

    await saveAppLinkSettings(db, { values: APP, actorUserId: "usr_o" });
    expect(await getAppLinkSettings(db)).toEqual({
      iosTeamId: "ABCDE12345",
      iosBundleId: "com.acme.app",
      appStoreId: "1234567890",
      androidPackageName: "com.acme.app",
      androidCertFingerprints: [FINGERPRINT],
      appUrlScheme: "acme",
    });
    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.type, "links.app_saved"));
    expect(audits.length).toBeGreaterThan(0);
  });

  it("serves the Universal Links and App Links files as JSON", async () => {
    await saveApp();
    const aasa = await get("/.well-known/apple-app-site-association");
    expect(aasa.status).toBe(200);
    expect(aasa.headers.get("content-type")).toBe("application/json");
    const body = (await aasa.json()) as {
      applinks: { details: { appIDs: string[] }[] };
    };
    expect(body.applinks.details[0]?.appIDs).toEqual(["ABCDE12345.com.acme.app"]);

    const links = await get("/.well-known/assetlinks.json");
    expect(links.status).toBe(200);
    expect(await links.json()).toEqual([
      expect.objectContaining({
        target: expect.objectContaining({
          package_name: "com.acme.app",
          sha256_cert_fingerprints: [FINGERPRINT],
        }),
      }),
    ]);
  });

  it("gives iPhones a page with the code, the App Store, and the app's scheme", async () => {
    await saveApp();
    const before = await clickCount();
    const response = await tap(UA.iphone, { "accept-language": "en-US" });
    expect(response.status).toBe(200);
    const html = await response.text();
    // Before any store read: the business name stands in for the app, and no offer is shown.
    expect(html).toContain("Ada Reviews invited you");
    expect(html).toContain("<b>Acme</b>");
    expect(html).toContain("Ada Reviews&#39;s referral code");
    expect(html).toContain(`>${code.toUpperCase()}<`);
    expect(html).toContain('href="https://apps.apple.com/app/id1234567890"');
    const clickId = /betterrewards_referral=(clk_[0-9a-f]{32})/.exec(html)?.[1];
    expect(html).toContain(
      `href="acme://betterrewards?via=${code}&amp;betterrewards_referral=${clickId}&amp;br_days=60"`,
    );
    // The click is recorded once, as a short-link click, and the page carries its id.
    expect(await clickCount()).toBe(before + 1);
    const [click] = await db.select().from(clicks).where(eq(clicks.id, clickId!));
    expect(click).toMatchObject({ source: "short_link", isBot: false });
  });

  it("gives Android a page whose badge opens the app, or Google Play with the click as referrer", async () => {
    await saveApp();
    expect(await storeLink(UA.androidChrome)).toMatch(
      new RegExp(
        `^intent://go\\.example\\.com/${code}\\?via=${code}&betterrewards_referral=clk_[0-9a-f]{32}&br_days=60#Intent;scheme=https;package=com\\.acme\\.app;`,
      ),
    );

    const play = new URL(await storeLink(UA.androidWebView));
    expect(play.hostname).toBe("play.google.com");
    expect(play.searchParams.get("id")).toBe("com.acme.app");
    const referrer = new URLSearchParams(play.searchParams.get("referrer") ?? "");
    expect(referrer.get("via")).toBe(code);
    expect(referrer.get("betterrewards_referral")).toMatch(/^clk_[0-9a-f]{32}$/);
    expect(referrer.get("br_days")).toBe("60");
  });

  it("keeps computers and bots on the website with the click", async () => {
    for (const userAgent of [UA.desktop, UA.bot]) {
      const response = await tap(userAgent);
      expect(response.status).toBe(302);
      const target = new URL(response.headers.get("location")!);
      expect(target.origin + target.pathname).toBe("https://acme.example.com/pricing");
      expect(target.searchParams.get("via")).toBe(code);
      expect(target.searchParams.get("betterrewards_referral")).toMatch(/^clk_/);
    }
  });

  it("sends phones to the website for a program that turns app links off", async () => {
    await saveApp();
    await updateProgram(db, programId, { ...TERMS, appLinks: false }, "usr_o");
    for (const userAgent of [UA.iphone, UA.androidChrome]) {
      const response = await tap(userAgent);
      expect(response.status).toBe(302);
      expect(new URL(response.headers.get("location")!).hostname).toBe("acme.example.com");
    }
    await updateProgram(db, programId, { ...TERMS, appLinks: true }, "usr_o");
    expect((await tap(UA.iphone)).status).toBe(200);
  });

  it("routes each platform only once its store is known", async () => {
    await saveAppLinkSettings(db, {
      values: { ...APP, appStoreId: null },
      actorUserId: "usr_o",
    });
    // No App Store id: iPhones go to the website, but the app can still open on links.
    expect((await tap(UA.iphone)).status).toBe(302);
    expect((await get("/.well-known/apple-app-site-association")).status).toBe(200);
    expect(await (await tap(UA.androidChrome)).text()).toContain('href="intent://');
    await saveAppLinkSettings(db, { values: APP, actorUserId: "usr_o" });
  });

  it("shows the app as the App Store lists it, and the program's discount", async () => {
    await saveApp();
    await db
      .update(settings)
      .set({
        appStoreListing: {
          listing: {
            name: "Acme: Habit Tracker",
            developer: "Acme Inc.",
            category: "Health & Fitness",
            iconUrl: "https://is1-ssl.mzstatic.com/icon.png",
            rating: 4.8,
            ratingCount: 12_000,
            screenshots: ["https://is1-ssl.mzstatic.com/1.png"],
          },
          error: null,
          syncedAt: "2026-12-06T00:00:00.000Z",
        },
      })
      .where(eq(settings.id, 1));
    // The offer is the program's customer discount, which the owner's own store offers give here.
    const discounted = {
      ...TERMS,
      discount: { bps: 2000, duration: "repeating" as const, months: 3 },
    };
    await updateProgram(
      db,
      programId,
      { ...discounted, appStoreOfferId: "pro_ref", googlePlayOfferId: "launch" },
      "usr_o",
    );

    const ios = await (await tap(UA.iphone, { "accept-language": "en-US" })).text();
    expect(ios).toContain("<b>Acme: Habit Tracker</b>");
    expect(ios).toContain("4.8 · 12K ratings");
    expect(ios).toContain('<div class="big">20% off your first 3 months</div>');

    const android = await (await tap(UA.androidChrome, { "accept-language": "zh-CN" })).text();
    expect(android).toContain('<div class="big">前 3 个月 8 折</div>');
    // Android shows the App Store listing too, without the App Store's rating.
    expect(android).toContain("<b>Acme: Habit Tracker</b>");
    expect(android).toContain('src="https://is1-ssl.mzstatic.com/1.png"');
    expect(android).not.toContain("个评分");

    // A store without an offer sells at the full price: its page promises no discount.
    await updateProgram(
      db,
      programId,
      { ...discounted, appStoreOfferId: "pro_ref", googlePlayOfferId: null },
      "usr_o",
    );
    const fullPrice = await (await tap(UA.androidChrome, { "accept-language": "zh-CN" })).text();
    expect(fullPrice).not.toContain("折");
    expect(fullPrice).toContain("Ada Reviews 的推荐码");
    expect(await (await tap(UA.iphone)).text()).toContain("20% off your first 3 months");

    // Or the store sells referred customers a product that already costs less.
    const yearly = { provider: "google_play" as const, basePlanId: "yearly", billingPeriod: "P1Y" };
    await db.insert(storeProducts).values([
      { ...yearly, id: "spr_pro", productId: "pro", name: "Pro" },
      { ...yearly, id: "spr_pro_partner", productId: "pro_partner", name: "Pro (partner)" },
    ]);
    await updateProgram(
      db,
      programId,
      {
        ...discounted,
        storeProducts: [
          { id: "spr_pro", referralProductId: "spr_pro_partner", createOffer: false },
        ],
      },
      "usr_o",
    );
    const cheaper = await (await tap(UA.androidChrome, { "accept-language": "zh-CN" })).text();
    expect(cheaper).toContain('<div class="big">首年 8 折</div>');
  });

  it("serves the store badges on the short-link domain", async () => {
    const badge = await get("/_br/badges/appStoreZh");
    expect(badge.status).toBe(200);
    expect(badge.headers.get("content-type")).toBe("image/svg+xml");
    expect((await get("/_br/badges/nope")).status).toBe(404);
  });

  it("still leaves the bare domain and unknown codes alone", async () => {
    const root = await get("/", { "user-agent": UA.iphone });
    expect(root.headers.get("location")).toBe("https://rewards.example.com/");
    expect((await get("/nobody-here", { "user-agent": UA.iphone })).status).toBe(404);
  });
});
