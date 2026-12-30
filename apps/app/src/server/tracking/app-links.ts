import { randomBytes } from "node:crypto";
import { MESSAGES, type Locale } from "../../i18n/messages";
import { playStoreUrl } from "../../lib/app-links";
import { BADGES, isBadgeName } from "./badges";
import { isLikelyBot } from "./clicks";

// Where a short link on TRACKING_DOMAIN sends a phone visitor when the owner's app is set up.
// The request only reaches the instance when the phone did not open the app itself (the app is
// not installed, or the link was opened inside another app's browser). Both platforms get a page
// with the app as its store shows it, the program's discount and the partner's code, and the
// store badge: Android continues to Google Play with the click in the install referrer, iOS
// copies the code first.

export type PhonePlatform = "ios" | "android";

/** iPhone and Android phones and tablets; iPadOS reports a Mac and is treated as a computer. */
export function phonePlatform(userAgent: string | null): PhonePlatform | null {
  if (!userAgent || isLikelyBot(userAgent)) return null;
  if (/\bAndroid\b/i.test(userAgent)) return "android";
  if (/\b(iPhone|iPod|iPad)\b/.test(userAgent)) return "ios";
  return null;
}

/** Android WebViews (inside other apps) cannot open intent: links. */
export const isAndroidWebView = (userAgent: string) => /;\s?wv\)/.test(userAgent);

/**
 * Android: an intent: link that opens the app on the same short link (with the click id, so the
 * app records no second click) when it is installed, and otherwise falls back to Google Play
 * with the click id in the install referrer. WebViews get the Play link directly.
 */
export function androidTarget(input: {
  host: string;
  code: string;
  params: URLSearchParams;
  packageName: string;
  userAgent: string;
}): string {
  const query = input.params.toString();
  const store = playStoreUrl(input.packageName, query);
  if (isAndroidWebView(input.userAgent)) return store;
  const path = `${input.host}/${encodeURIComponent(input.code)}?${query}`;
  return `intent://${path}#Intent;scheme=https;package=${input.packageName};S.browser_fallback_url=${encodeURIComponent(store)};end`;
}

/** The app's own scheme link carrying the click, for "Open the app" on the iOS page. */
export const schemeLink = (scheme: string, params: URLSearchParams) =>
  `${scheme}://betterrewards?${params.toString()}`;

/** English unless the browser prefers Chinese. */
export function pageLocale(acceptLanguage: string | null): Locale {
  return acceptLanguage?.trim().toLowerCase().startsWith("zh") ? "zh" : "en";
}

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);

/** "Ada Reviews" → "AR", "小明" → "小". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[1]] : [words[0] ?? "?"];
  return letters
    .map((word) => Array.from(word ?? "")[0] ?? "")
    .join("")
    .toUpperCase();
}

export type PageApp = {
  name: string;
  developer: string | null;
  category: string | null;
  iconUrl: string | null;
  rating: number | null;
  ratingCount: number | null;
  screenshots: string[];
};

export type AppLinkPageInput = {
  platform: PhonePlatform;
  locale: Locale;
  partnerName: string;
  code: string;
  app: PageApp;
  /** The program's customer discount, worded, e.g. "20% off your first payment". */
  offer: string | null;
  /** App Store listing (iOS), or the intent: / Google Play link (Android). */
  storeUrl: string;
  /** The app's own scheme link, for people inside another app's browser. */
  openAppUrl: string | null;
  websiteUrl: string;
  /** The short-link domain, shown in the footer. */
  domain: string;
};

/** A string as a JavaScript literal inside the page's script. */
const script = (value: string) => JSON.stringify(value).replaceAll("<", "\\u003c");

const compact = (count: number, locale: Locale) =>
  new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en-US", { notation: "compact" }).format(count);

/**
 * The page a phone without the app sees: the app as its store shows it, the partner's offer and
 * code as a coupon, and the official store badge. iPhones copy the partner's link on the way to the
 * App Store, for the app to recognize (a link, unlike a code, can be told from other copied text
 * without reading it); on Android, Google Play hands the referral to the app. The code is the
 * fallback on both. Works without JavaScript; the script only copies.
 */
export function appLinkPage(input: AppLinkPageInput): Response {
  const t = MESSAGES[input.locale].appLinkPage;
  const zh = input.locale === "zh";
  const nonce = randomBytes(16).toString("base64");
  const e = escapeHtml;
  const appName = e(input.app.name);
  const code = e(input.code.toUpperCase());
  const ios = input.platform === "ios";
  const badge = ios
    ? zh
      ? BADGES.appStoreZh
      : BADGES.appStoreEn
    : zh
      ? BADGES.googlePlayZh
      : BADGES.googlePlayEn;
  const badgeName = ios ? (zh ? "appStoreZh" : "appStoreEn") : zh ? "googlePlayZh" : "googlePlayEn";
  const badgeHeight = ios ? 46 : 42;

  const icon = input.app.iconUrl
    ? `<img class="icon" src="${e(input.app.iconUrl)}" alt="" width="64" height="64">`
    : `<div class="icon letter" aria-hidden="true">${e(Array.from(input.app.name)[0] ?? "")}</div>`;
  const meta = [input.app.developer, input.app.category]
    .filter(Boolean)
    .map((part) => e(part ?? ""))
    .join(" · ");
  const rating =
    input.app.rating !== null && input.app.ratingCount
      ? `<div class="rating"><span class="stars" style="--r:${Math.max(0, Math.min(5, input.app.rating)) * 20}%" aria-hidden="true"></span>${input.app.rating.toFixed(1)} · ${e(fill(t.ratings, { count: compact(input.app.ratingCount, input.locale) }))}</div>`
      : "";
  const shots = input.app.screenshots.length
    ? `<div class="shots" role="list" aria-label="${e(fill(t.screenshots, { app: input.app.name }))}">${input.app.screenshots
        .map((url) => `<img role="listitem" src="${e(url)}" alt="" loading="lazy">`)
        .join("")}</div>`
    : "";
  const coupon = input.offer
    ? `<div class="top"><div class="from">${e(fill(t.from, { partner: input.partnerName }))}</div><div class="big">${e(input.offer)}</div></div><div class="cut"></div>`
    : `<div class="top"><div class="big small">${e(fill(t.codeFrom, { partner: input.partnerName }))}</div></div><div class="cut"></div>`;
  const openApp = input.openAppUrl
    ? `<a class="link" href="${e(input.openAppUrl)}">${e(fill(t.openApp, { app: input.app.name }))}</a>`
    : "";

  const html = `<!doctype html><html lang="${zh ? "zh-CN" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${e(fill(t.title, { partner: input.partnerName, app: input.app.name }))}</title><style>
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:#fff;color:#1c1c1e;font-family:${ios ? '-apple-system,"SF Pro Text",system-ui,sans-serif' : 'Roboto,"Google Sans",system-ui,sans-serif'};line-height:1.4}
main{max-width:440px;margin:0 auto;padding:20px 16px 0}
.who{display:flex;align-items:center;gap:10px}.avatar{width:36px;height:36px;border-radius:50%;background:#ffe2c7;color:#9a4b12;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px;flex:none}
.who b{display:block;font-size:15px}.who span{font-size:12px;color:#6b6b70}
.app{display:flex;gap:14px;align-items:center;margin-top:16px;padding:14px;border-radius:16px;background:${ios ? "#f2f2f7" : "#f1f3f4"}}
.icon{width:64px;height:64px;border-radius:${ios ? "15px" : "50%"};flex:none;object-fit:cover;box-shadow:0 0 0 1px rgba(0,0,0,.06)}
.letter{display:flex;align-items:center;justify-content:center;background:#5b5bf7;color:#fff;font-size:28px;font-weight:800}
.app b{display:block;font-size:16px}.app .meta{font-size:12px;color:#6b6b70;margin-top:1px}
.rating{font-size:12px;color:#6b6b70;margin-top:3px;display:flex;align-items:center;gap:6px}
.stars{position:relative;display:inline-block;font-size:12px;letter-spacing:1px;color:#d1d1d6}.stars:before{content:"★★★★★"}
.stars:after{content:"★★★★★";position:absolute;left:0;top:0;width:var(--r);overflow:hidden;color:#ff9500}
.shots{display:flex;gap:8px;overflow-x:auto;margin:12px -16px 0;padding:0 16px;scroll-padding:0 16px;scroll-snap-type:x mandatory;scrollbar-width:none}
.shots::-webkit-scrollbar{display:none}.shots img{height:240px;width:auto;flex:none;border-radius:${ios ? "16px" : "10px"};scroll-snap-align:start;box-shadow:0 0 0 1px rgba(0,0,0,.06)}
.coupon{margin-top:18px;border-radius:16px;background:#fff4e5;border:1px solid #ffd8a8}
.top{padding:14px 18px 12px}.from{font-size:12px;font-weight:700;color:#b35c12}
.big{font-size:22px;font-weight:800;line-height:1.2;margin-top:3px}.big.small{font-size:16px;margin:0}
.cut{position:relative;border-top:2px dashed #ffc078;margin:0 16px}
.cut:before,.cut:after{content:"";position:absolute;top:-11px;width:20px;height:20px;border-radius:50%;background:#fff;border:1px solid #ffd8a8}
.cut:before{left:-27px;clip-path:inset(0 0 0 50%)}.cut:after{right:-27px;clip-path:inset(0 50% 0 0)}
.bottom{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 18px 14px}
.bottom small{display:block;font-size:12px;color:#7a5530}
.code{font:700 20px/1.25 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.08em;word-break:break-all;user-select:all;-webkit-user-select:all}
.copy{font:inherit;font-size:14px;font-weight:700;color:#fff;background:#1c1c1e;border:0;border-radius:999px;padding:8px 16px;cursor:pointer;flex:none}
.store{display:flex;align-items:center;justify-content:center;height:60px;margin-top:16px;border-radius:14px;background:#000;border:1px solid #a6a6a6}
.store img{height:${badgeHeight}px;width:${Math.round(badgeHeight * badge.aspectRatio)}px}
.hint{font-size:12.5px;color:#6b6b70;text-align:center;margin:10px 0 0}.hint.ok{color:#137333}
.link{display:block;text-align:center;color:${ios ? "#5b5bf7" : "#1a73e8"};font-size:14px;font-weight:600;text-decoration:none;padding:10px}
.web{color:#6b6b70;font-weight:500}
footer{margin-top:20px;padding:14px 16px 24px;border-top:1px solid #f2f2f7;font-size:12px;color:#8e8e93;text-align:center}
</style></head><body><main>
<div class="who"><div class="avatar" aria-hidden="true">${e(initials(input.partnerName))}</div><div><b>${e(fill(t.invited, { partner: input.partnerName }))}</b><span>${e(fill(t.partnerOf, { app: input.app.name }))}</span></div></div>
<div class="app">${icon}<div><b>${appName}</b>${meta ? `<div class="meta">${meta}</div>` : ""}${rating}</div></div>
${shots}
<div class="coupon">${coupon}<div class="bottom"><div><small>${e(ios ? t.enterCode : t.autoApplied)}</small><div class="code" id="code">${code}</div></div><button class="copy" id="copy" type="button" data-copied="${e(t.copied)}">${e(t.copy)}</button></div></div>
<a class="store" id="store" href="${e(input.storeUrl)}" aria-label="${e(ios ? t.appStore : t.googlePlay)}"><img src="/_br/badges/${badgeName}" alt="${e(ios ? t.appStore : t.googlePlay)}"></a>
<p class="hint${ios ? "" : " ok"}">${e(ios ? t.iosHint : t.androidHint)}</p>
${openApp}
<a class="link web" href="${e(input.websiteUrl)}">${e(t.website)}</a>
</main><footer>${e(fill(t.official, { app: input.app.name }))} · ${e(input.domain)}</footer>
<script nonce="${nonce}">
(function(){
function fallback(text){var area=document.createElement("textarea");area.value=text;area.setAttribute("readonly","");area.style.position="fixed";area.style.opacity="0";document.body.appendChild(area);area.select();try{document.execCommand("copy")}catch(e){}document.body.removeChild(area)}
function copy(text){try{if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).catch(function(){fallback(text)})}else{fallback(text)}}catch(e){fallback(text)}}
var button=document.getElementById("copy");if(button)button.addEventListener("click",function(){copy(${script(input.code.toUpperCase())});button.textContent=button.getAttribute("data-copied")||""});
${ios ? `var store=document.getElementById("store");if(store)store.addEventListener("click",function(){copy(${script(`https://${input.domain}/${input.code}`)})});` : ""}})();
</script></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; img-src 'self' https: data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "referrer-policy": "no-referrer",
      vary: "user-agent, accept-language",
    },
  });
}

/** The badge files the page links to, cached for a year (they never change under one name). */
export function badgeResponse(name: string): Response | null {
  if (!isBadgeName(name)) return null;
  const badge = BADGES[name];
  return new Response(Buffer.from(badge.base64, "base64"), {
    status: 200,
    headers: {
      "content-type": badge.contentType,
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}
