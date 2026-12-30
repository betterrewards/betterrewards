import { landingUrlWithAdParameters } from "@betterrewards/core";
import { type StoreProvider, storeForPlatform } from "../billing/store";
import {
  type AppLinkSettings,
  appleAppSiteAssociation,
  appStoreUrl,
  assetLinks,
} from "../../lib/app-links";
import { clientIp, requestHost, tooManyRequests } from "../http";
import { consumeRateLimit, RATE_LIMITS } from "../rate-limit";
import type { AppContext } from "../context";
import { and, eq } from "drizzle-orm";
import type { Database } from "../db/index";
import {
  programStoreOffers,
  programStoreProducts,
  programs,
  settings,
  storeProducts,
} from "../db/schema/index";
import { getAppLinkSettings } from "../services/app-links";
import {
  isTrackingHost,
  TRACKING_CHECK_PATH,
  trackingDomainToken,
} from "../services/tracking-domain";
import { describeDiscount, describeDiscountForPeriods } from "../../lib/referral-discount";
import type { StoreListing } from "../../lib/store-listings";
import {
  androidTarget,
  appLinkPage,
  badgeResponse,
  type PageApp,
  pageLocale,
  phonePlatform,
  type PhonePlatform,
  schemeLink,
} from "./app-links";
import {
  type ActiveCode,
  clickParams,
  closedProgramForCode,
  discountedProducts,
  findActiveCode,
  normalizeChannel,
  recordClick,
  redirectTarget,
} from "./clicks";

function notFoundPage(): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link not found</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif;background:#f4f4f5;color:#18181b"><div style="max-width:420px;padding:24px"><h1 style="font-size:20px;margin:0 0 8px">Link not found</h1><p style="margin:0;color:#52525b">This referral link does not exist or is no longer active.</p></div></body></html>`;
  return new Response(html, {
    status: 404,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** A neutral page for a link whose program has ended; no click is recorded. */
export function programEndedPage(programName: string): Response {
  const name = escapeHtml(programName);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Program ended</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f4f4f5;color:#18181b;font-family:system-ui,sans-serif;padding:24px"><main style="max-width:420px;text-align:center"><h1 style="font-size:24px;margin:0 0 8px">This program has ended</h1><p style="margin:0;color:#52525b;line-height:1.5">The ${name} partner program is no longer running, so this link does not lead anywhere.</p></main></body></html>`;
  return new Response(html, {
    status: 410,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

const WELL_KNOWN = {
  "/.well-known/apple-app-site-association": appleAppSiteAssociation,
  "/.well-known/assetlinks.json": assetLinks,
} as const;
type WellKnownPath = keyof typeof WELL_KNOWN;

/** The store badges the app link page shows (codes never contain "/", so no code is shadowed). */
const BADGE_PATH = "/_br/badges/";

const isWellKnownPath = (path: string): path is WellKnownPath => Object.hasOwn(WELL_KNOWN, path);

/**
 * The Universal Links / App Links files for the owner's app. Served as JSON with no redirect,
 * as iOS and Android require; 404 until the app is set up.
 */
async function wellKnownFile(ctx: AppContext, path: WellKnownPath): Promise<Response> {
  const body = WELL_KNOWN[path](await getAppLinkSettings(ctx.db));
  if (!body) {
    return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  }
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      "content-type": "application/json",
      // Apple's CDN and Android re-fetch these themselves; an hour keeps edits quick to land.
      "cache-control": "public, max-age=3600",
      "access-control-allow-origin": "*",
    },
  });
}

/**
 * Where a recorded click goes: phones to the owner's app when the program sends them there and
 * the app is set up, everyone else (and bots) to the program's website.
 */
async function destination(
  request: Request,
  ctx: AppContext,
  code: ActiveCode,
  clickId: string,
  host: string,
): Promise<Response> {
  const website = redirectTarget(code, clickId);
  const userAgent = request.headers.get("user-agent");
  const platform = code.appLinks ? phonePlatform(userAgent) : null;
  const app: AppLinkSettings | null = platform ? await getAppLinkSettings(ctx.db) : null;
  const params = clickParams(code, clickId);

  const storeUrl =
    platform === "android" && app?.androidPackageName
      ? androidTarget({
          host,
          code: code.code,
          params,
          packageName: app.androidPackageName,
          userAgent: userAgent ?? "",
        })
      : platform === "ios" && app?.appStoreId
        ? appStoreUrl(app.appStoreId)
        : null;
  if (platform && app && storeUrl) {
    const [[brand], [program]] = await Promise.all([
      ctx.db
        .select({
          businessName: settings.businessName,
          logoUrl: settings.logoUrl,
          appStore: settings.appStoreListing,
        })
        .from(settings),
      ctx.db
        .select({
          percentOffBps: programs.discountBps,
          duration: programs.couponDuration,
          months: programs.couponDurationMonths,
          appStoreOfferId: programs.appStoreOfferId,
          googlePlayOfferId: programs.googlePlayOfferId,
        })
        .from(programs)
        .where(eq(programs.id, code.programId)),
    ]);
    const locale = pageLocale(request.headers.get("accept-language"));
    // The program's customer discount, only where this store gives it: through the offers that
    // are live there, worded per billing period ("first 3 months" monthly, "first year" yearly),
    // or through an offer the owner set up and entered under Mobile offers.
    const terms =
      program?.percentOffBps && program.duration
        ? {
            percentOff: program.percentOffBps / 100,
            duration: program.duration,
            months: program.months,
          }
        : null;
    const appStore = storeForPlatform(platform);
    const livePeriods =
      terms && appStore ? await liveOfferPeriods(ctx.db, code.programId, appStore) : [];
    const ownOfferId = platform === "ios" ? program?.appStoreOfferId : program?.googlePlayOfferId;
    const discount = !terms
      ? null
      : livePeriods.length > 0
        ? describeDiscountForPeriods(terms, locale, livePeriods)
        : ownOfferId
          ? describeDiscount(terms, locale)
          : null;
    return appLinkPage({
      platform,
      locale,
      partnerName: code.partnerName,
      code: code.code,
      app: pageApp(platform, brand?.appStore?.listing ?? null, {
        name: brand?.businessName.trim() || host,
        logoUrl: brand?.logoUrl ?? null,
      }),
      offer: discount,
      storeUrl,
      openAppUrl: app.appUrlScheme ? schemeLink(app.appUrlScheme, params) : null,
      websiteUrl: website,
      domain: host,
    });
  }
  return redirect(website);
}

/** Billing periods of the products this store sells referred customers at the discount. */
async function liveOfferPeriods(
  db: Database,
  programId: string,
  provider: StoreProvider,
): Promise<(string | null)[]> {
  const rows = await db
    .selectDistinct({ id: storeProducts.id, period: storeProducts.billingPeriod })
    .from(programStoreProducts)
    .innerJoin(storeProducts, eq(storeProducts.id, programStoreProducts.storeProductId))
    .innerJoin(
      programStoreOffers,
      and(
        eq(programStoreOffers.programId, programStoreProducts.programId),
        eq(programStoreOffers.storeProductId, programStoreProducts.storeProductId),
        eq(programStoreOffers.status, "active"),
      ),
    )
    .where(
      and(eq(programStoreProducts.programId, programId), eq(storeProducts.provider, provider)),
    );
  const cheaper = (await discountedProducts(db, programId)).filter(
    (row) => row.provider === provider,
  );
  return [...rows.map((row) => row.period), ...cheaper.map((row) => row.billingPeriod)];
}

/**
 * The app as the page shows it: its App Store listing on both platforms (Google Play has no
 * public listing API, and an Expo app looks the same on both), without the App Store's rating on
 * Android; without a listing, the business name and logo.
 */
export function pageApp(
  platform: PhonePlatform,
  listing: StoreListing | null,
  brand: { name: string; logoUrl: string | null },
): PageApp {
  if (listing) {
    return platform === "ios" ? listing : { ...listing, rating: null, ratingCount: null };
  }
  return {
    name: brand.name,
    developer: null,
    category: null,
    iconUrl: brand.logoUrl,
    rating: null,
    ratingCount: null,
    screenshots: [],
  };
}

function redirect(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: {
      location,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer-when-downgrade",
      vary: "user-agent",
    },
  });
}

/**
 * Short links on the short-link domain: GET /<code> records a click, then sends the visitor on: to the
 * program's destination with ?via=<code>&betterrewards_referral=<id> (which the snippet turns
 * into the cookie), or, for phones when the owner's app is set up, to the app or its store.
 * Also serves the app's Universal Links / App Links files. Returns null for requests that are
 * not for the tracking host.
 */
export async function handleTrackingHost(
  request: Request,
  ctx: AppContext,
  socketIp: string | undefined,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname === "/api/health") return null;
  const host = requestHost(request);
  if (!(await isTrackingHost(ctx, host))) return null;

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  }
  if (url.pathname === TRACKING_CHECK_PATH) {
    // Read by the console in the owner's browser, from its own address.
    return new Response(trackingDomainToken(ctx.env.AUTH_SECRET, host), {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
      },
    });
  }
  if (isWellKnownPath(url.pathname)) return wellKnownFile(ctx, url.pathname);
  if (url.pathname.startsWith(BADGE_PATH)) {
    return badgeResponse(url.pathname.slice(BADGE_PATH.length)) ?? notFoundPage();
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length !== 1 || !segments[0]) {
    // The bare short-link domain leads to the app, unless the app's address is not known yet.
    const app = new URL(ctx.env.APP_URL);
    return segments.length === 0 && app.host !== host
      ? Response.redirect(app.origin, 302)
      : notFoundPage();
  }

  const ip = clientIp(request, ctx.env.TRUST_PROXY, socketIp, ctx.env.TRUST_PROXY_HOPS);
  const limit = await consumeRateLimit(ctx.db, RATE_LIMITS.redirect, ip);
  if (!limit.allowed) return tooManyRequests(limit);

  let rawCode: string;
  try {
    rawCode = decodeURIComponent(segments[0]);
  } catch {
    return notFoundPage();
  }
  const code = await findActiveCode(ctx.db, rawCode);
  if (!code) {
    const ended = await closedProgramForCode(ctx.db, rawCode);
    return ended ? programEndedPage(ended) : notFoundPage();
  }

  const clickId = await recordClick(ctx, {
    code,
    source: "short_link",
    // Only the recorded landing page gains the request's recognised advertising parameters
    // (gclid and friends), so the paid-search risk hint can see them; the redirect target
    // below is unchanged.
    landingUrl: landingUrlWithAdParameters(code.destinationUrl, url.searchParams),
    channel: normalizeChannel(url.searchParams.get("br_ch")),
    referrer: request.headers.get("referer"),
    userAgent: request.headers.get("user-agent"),
  });
  return destination(request, ctx, code, clickId, host);
}
