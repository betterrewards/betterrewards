import { describe, expect, it } from "vitest";
import {
  appleAppSiteAssociation,
  assetLinks,
  EMPTY_APP_LINK_SETTINGS,
  normalizeAppStoreId,
  normalizeBundleId,
  normalizeFingerprint,
  normalizePackageName,
  normalizeScheme,
  normalizeTeamId,
  playStoreUrl,
  splitFingerprints,
} from "~/lib/app-links";
import { type AppLinkSettingsInput, parseAppLinkSettings } from "~/server/services/app-links";
import {
  androidTarget,
  appLinkPage,
  badgeResponse,
  initials,
  pageLocale,
  phonePlatform,
  schemeLink,
} from "~/server/tracking/app-links";
import { pageApp } from "~/server/tracking/redirect";

const FINGERPRINT =
  "14:6D:E9:83:C5:73:06:50:D8:EE:B9:95:2F:34:FC:64:16:A0:83:42:E6:1D:BE:A8:8A:04:96:B2:3F:CF:44:E5";

const UA = {
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  instagramIphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0.0",
  ipadOs:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  androidChrome:
    "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidWebView:
    "Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36",
  desktop:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  googlebot:
    "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
};

describe("app identifiers", () => {
  it("normalizes what owners paste and rejects the rest", () => {
    expect(normalizeTeamId(" abcde12345 ")).toBe("ABCDE12345");
    expect(normalizeTeamId("ABCDE1234")).toBeNull();
    expect(normalizeBundleId("com.acme.app")).toBe("com.acme.app");
    expect(normalizeBundleId("acme")).toBeNull();
    expect(normalizeAppStoreId("1234567890")).toBe("1234567890");
    expect(normalizeAppStoreId("id1234567890")).toBe("1234567890");
    expect(normalizeAppStoreId("https://apps.apple.com/us/app/acme/id1234567890?l=zh")).toBe(
      "1234567890",
    );
    expect(normalizeAppStoreId("12ab")).toBeNull();
    expect(normalizePackageName("com.acme.app")).toBe("com.acme.app");
    expect(normalizePackageName("com.1acme")).toBeNull();
    expect(normalizeFingerprint(FINGERPRINT.toLowerCase())).toBe(FINGERPRINT);
    expect(normalizeFingerprint(FINGERPRINT.replaceAll(":", ""))).toBe(FINGERPRINT);
    expect(normalizeFingerprint("AB:CD")).toBeNull();
    expect(normalizeScheme("Acme://")).toBe("acme");
    expect(normalizeScheme("https")).toBeNull();
    expect(normalizeScheme("acme app")).toBeNull();
    expect(splitFingerprints(`${FINGERPRINT}\n ${FINGERPRINT}, x`)).toEqual([
      FINGERPRINT,
      FINGERPRINT,
      "x",
    ]);
  });

  it("validates the settings as a whole, naming the field that is wrong", () => {
    const empty: AppLinkSettingsInput = {
      iosTeamId: null,
      iosBundleId: null,
      appStoreId: null,
      androidPackageName: null,
      androidCertFingerprints: [],
      appUrlScheme: null,
    };
    expect(parseAppLinkSettings(empty)).toEqual(EMPTY_APP_LINK_SETTINGS);
    expect(
      parseAppLinkSettings({
        iosTeamId: "abcde12345",
        iosBundleId: "com.acme.app",
        appStoreId: "id1234567890",
        androidPackageName: "com.acme.app",
        androidCertFingerprints: [FINGERPRINT.toLowerCase(), "", FINGERPRINT],
        appUrlScheme: "acme://",
      }),
    ).toEqual({
      iosTeamId: "ABCDE12345",
      iosBundleId: "com.acme.app",
      appStoreId: "1234567890",
      androidPackageName: "com.acme.app",
      androidCertFingerprints: [FINGERPRINT],
      appUrlScheme: "acme",
    });

    const code = (input: Partial<AppLinkSettingsInput>) => {
      try {
        parseAppLinkSettings({ ...empty, ...input });
        return null;
      } catch (error) {
        return (error as { code?: string }).code;
      }
    };
    expect(code({ iosTeamId: "nope" })).toBe("invalid_team_id");
    expect(code({ iosTeamId: "ABCDE12345" })).toBe("ios_incomplete");
    expect(code({ appStoreId: "abc" })).toBe("invalid_app_store_id");
    expect(code({ androidCertFingerprints: [FINGERPRINT] })).toBe("android_incomplete");
    expect(code({ androidPackageName: "com.acme", androidCertFingerprints: ["AB"] })).toBe(
      "invalid_fingerprint",
    );
    expect(code({ appUrlScheme: "http" })).toBe("invalid_scheme");
    // An App Store id alone is enough to route iPhones; Universal Links can come later.
    expect(code({ appStoreId: "1234567890" })).toBeNull();
  });
});

describe("Universal Links and App Links files", () => {
  const settings = {
    ...EMPTY_APP_LINK_SETTINGS,
    iosTeamId: "ABCDE12345",
    iosBundleId: "com.acme.app",
    androidPackageName: "com.acme.app",
    androidCertFingerprints: [FINGERPRINT],
  };

  it("lets every short link open the app, but not the bare domain or the files", () => {
    expect(appleAppSiteAssociation(EMPTY_APP_LINK_SETTINGS)).toBeNull();
    const details = appleAppSiteAssociation(settings)?.applinks.details[0];
    expect(details?.appIDs).toEqual(["ABCDE12345.com.acme.app"]);
    expect(details?.components).toEqual([
      expect.objectContaining({ "/": "/", exclude: true }),
      { "/": "/.well-known/*", exclude: true },
      expect.objectContaining({ "/": "/*" }),
    ]);
  });

  it("verifies the Android package with its signing certificates", () => {
    expect(assetLinks({ ...settings, androidCertFingerprints: [] })).toBeNull();
    expect(assetLinks(settings)).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: "com.acme.app",
          sha256_cert_fingerprints: [FINGERPRINT],
        },
      },
    ]);
  });
});

describe("phone routing", () => {
  it("tells iPhones and Android phones from computers, iPads on iPadOS and bots", () => {
    expect(phonePlatform(UA.iphone)).toBe("ios");
    expect(phonePlatform(UA.instagramIphone)).toBe("ios");
    expect(phonePlatform(UA.androidChrome)).toBe("android");
    expect(phonePlatform(UA.androidWebView)).toBe("android");
    expect(phonePlatform(UA.ipadOs)).toBeNull();
    expect(phonePlatform(UA.desktop)).toBeNull();
    expect(phonePlatform(UA.googlebot)).toBeNull();
    expect(phonePlatform(null)).toBeNull();
  });

  const params = new URLSearchParams({
    via: "alice",
    betterrewards_referral: "clk_0123456789abcdef0123456789abcdef",
    br_days: "30",
  });

  it("puts the click in the Play install referrer, which the SDK reads on first launch", () => {
    const url = new URL(playStoreUrl("com.acme.app", params.toString()));
    expect(url.origin + url.pathname).toBe("https://play.google.com/store/apps/details");
    expect(url.searchParams.get("id")).toBe("com.acme.app");
    expect(Object.fromEntries(new URLSearchParams(url.searchParams.get("referrer") ?? ""))).toEqual(
      Object.fromEntries(params),
    );
  });

  it("opens the app on Android when installed, else Google Play; WebViews go to Play", () => {
    const input = {
      host: "go.example.com",
      code: "alice",
      params,
      packageName: "com.acme.app",
    };
    const intent = androidTarget({ ...input, userAgent: UA.androidChrome });
    expect(intent).toMatch(
      /^intent:\/\/go\.example\.com\/alice\?via=alice&betterrewards_referral=clk_[0-9a-f]{32}&br_days=30#Intent;scheme=https;package=com\.acme\.app;S\.browser_fallback_url=/,
    );
    const fallback = decodeURIComponent(/S\.browser_fallback_url=([^;]+);end$/.exec(intent)![1]!);
    expect(fallback).toBe(playStoreUrl("com.acme.app", params.toString()));

    expect(androidTarget({ ...input, userAgent: UA.androidWebView })).toBe(fallback);
  });

  it("links to the app's own scheme with the click", () => {
    expect(schemeLink("acme", params)).toBe(`acme://betterrewards?${params.toString()}`);
  });
});

describe("the app link page", () => {
  const base = {
    platform: "ios" as const,
    locale: "en" as const,
    partnerName: 'Ada <script>alert("x")</script>',
    code: "alice",
    app: {
      name: "Acme: Habit Tracker",
      developer: "Acme Inc.",
      category: "Health & Fitness",
      iconUrl: "https://is1-ssl.mzstatic.com/icon.png",
      rating: 4.8,
      ratingCount: 12_345,
      screenshots: ["https://is1-ssl.mzstatic.com/1.png", "https://is1-ssl.mzstatic.com/2.png"],
    },
    offer: "20% off your first payment",
    storeUrl: "https://apps.apple.com/app/id1234567890",
    openAppUrl: null,
    websiteUrl: "https://acme.example.com/?via=alice&betterrewards_referral=clk_1",
    domain: "go.example.com",
  };

  it("shows the app, the offer and code as a coupon, and the App Store badge on iPhones", async () => {
    const response = appLinkPage(base);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(html).toContain("<b>Acme: Habit Tracker</b>");
    expect(html).toContain("Acme Inc. · Health &amp; Fitness");
    expect(html).toContain("4.8 · 12K ratings");
    expect(html).toContain('src="https://is1-ssl.mzstatic.com/2.png"');
    expect(html).toContain('<div class="big">20% off your first payment</div>');
    expect(html).toContain('<div class="code" id="code">ALICE</div>');
    expect(html).toContain("Enter it before you subscribe");
    expect(html).toContain('href="https://apps.apple.com/app/id1234567890"');
    expect(html).toContain('src="/_br/badges/appStoreEn"');
    expect(html).toContain(
      'href="https://acme.example.com/?via=alice&amp;betterrewards_referral=clk_1"',
    );
    expect(html).toContain("Acme: Habit Tracker&#39;s official partner program · go.example.com");
    // The partner's name is text, never markup.
    expect(html).toContain("Ada &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; invited you");
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("Already installed");
    // The Copy button copies the code; the App Store badge the link, for the app to recognize.
    expect(html).toContain('copy("ALICE")');
    expect(html).toContain('copy("https://go.example.com/alice")');

    // Only the page's own script runs; images may come from the stores' CDNs.
    const csp = response.headers.get("content-security-policy") ?? "";
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("img-src 'self' https: data:");
  });

  it("on Android, shows the Google Play badge and says the referral applies by itself", async () => {
    const html = await appLinkPage({
      ...base,
      platform: "android",
      app: { ...base.app, rating: null, ratingCount: null },
      storeUrl:
        "intent://go.example.com/alice?via=alice#Intent;scheme=https;package=com.acme.app;end",
    }).text();
    expect(html).toContain('src="/_br/badges/googlePlayEn"');
    expect(html).toContain(
      'href="intent://go.example.com/alice?via=alice#Intent;scheme=https;package=com.acme.app;end"',
    );
    expect(html).toContain("Applied automatically when you install");
    expect(html).toContain("Install from here and the referral is applied for you.");
    expect(html).not.toContain("ratings");
    expect(html).toContain('copy("ALICE")');
    expect(html).not.toContain('copy("https://');
  });

  it("without an offer shows the code alone; in Chinese with Chinese badges", async () => {
    const html = await appLinkPage({
      ...base,
      locale: pageLocale("zh-CN,zh;q=0.9,en;q=0.8"),
      offer: null,
      app: { ...base.app, iconUrl: null, screenshots: [], rating: null, ratingCount: null },
      openAppUrl: "acme://betterrewards?via=alice",
    }).text();
    expect(html).toContain('lang="zh-CN"');
    expect(html).toContain("Ada &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; 的推荐码");
    expect(html).not.toContain('class="from"');
    expect(html).toContain('src="/_br/badges/appStoreZh"');
    expect(html).toContain('href="acme://betterrewards?via=alice"');
    expect(html).toContain("已安装？打开 Acme: Habit Tracker");
    expect(html).toContain('class="icon letter"');
    expect(html).not.toContain('class="shots"');
    expect(pageLocale("en-US,en")).toBe("en");
    expect(pageLocale(null)).toBe("en");
  });

  it("serves the official badges, and nothing else under their path", async () => {
    const apple = badgeResponse("appStoreEn");
    expect(apple?.headers.get("content-type")).toBe("image/svg+xml");
    expect(apple?.headers.get("cache-control")).toContain("immutable");
    expect(await apple?.text()).toContain("<svg");
    const play = badgeResponse("googlePlayZh");
    expect(play?.headers.get("content-type")).toBe("image/png");
    expect(
      Buffer.from(await play!.arrayBuffer())
        .subarray(1, 4)
        .toString(),
    ).toBe("PNG");
    expect(badgeResponse("toString")).toBeNull();
    expect(badgeResponse("../etc")).toBeNull();
  });

  it("reads the partner's initials, and which app to show", () => {
    expect(initials("Ada Reviews")).toBe("AR");
    expect(initials("小明")).toBe("小");

    const brand = { name: "Acme", logoUrl: "https://acme.example.com/logo.png" };
    expect(pageApp("ios", base.app, brand)).toBe(base.app);
    // Android shows the App Store listing, screenshots included, without the App Store's rating.
    expect(pageApp("android", base.app, brand)).toEqual({
      ...base.app,
      rating: null,
      ratingCount: null,
    });
    expect(pageApp("ios", null, brand)).toMatchObject({ name: "Acme", iconUrl: brand.logoUrl });
  });
});
