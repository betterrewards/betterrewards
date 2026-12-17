import {
  CLICK_COOKIE,
  CLICK_DAYS_PARAM,
  CLICK_METADATA_KEY,
  CLICK_PARAM,
  cookieDays,
  DEFAULT_COOKIE_DAYS,
  FIRST_CLICK_PARAM,
  isClickId,
  matchesDomain,
  parseDomainList,
  readReferralCode,
  referralParams,
} from "@betterrewards/sdk";

/**
 * Browser snippet, served by the instance at /v1/br.js:
 *
 *   <script async src="https://rewards.example.com/v1/br.js"></script>
 *   <script async src="https://rewards.example.com/v1/br.js" data-domain="example.com"></script>
 *   <script async src="https://rewards.example.com/v1/br.js" data-params="ref"></script>
 *   <script async src="https://rewards.example.com/v1/br.js" data-outbound="app.example.io"></script>
 *
 * On a page opened with ?via=<code> (or a legacy parameter listed in data-params) it reports
 * the click to the instance and stores the returned click id in a first-party cookie on the
 * registrable domain, so the signup or checkout page (another subdomain is fine) can read it.
 * The cookie lasts the program's attribution window; with a first-click program an existing
 * click is kept. Short links and links from the owner's other domains arrive with
 * ?betterrewards_referral=<id> and only need the cookie. Safari limits script-set cookies to 7 days, which is
 * why the click id is written into Stripe at signup/checkout rather than relying on the cookie.
 *
 * With data-outbound, links to those domains get ?betterrewards_referral=<id> plus the attribution
 * window (`br_days`) and first-click policy (`br_first`) when clicked, so attribution survives a move
 * from the marketing site to an app on another domain without changing those semantics.
 *
 * Stripe Payment Links (buy.stripe.com) and <stripe-pricing-table> elements are automatically
 * tagged with client_reference_id / client-reference-id unless data-stripe="false" is set.
 *
 * The other web providers' hosted checkouts are tagged too, unless data-checkout="false" is set:
 * Polar checkout links get ?reference_id=<id> (Polar keeps it in the checkout's metadata), Creem
 * payment links ?metadata[betterrewards_referral]=<id>, Dodo Payments payment links
 * ?metadata_betterrewards_referral=<id>, and Paddle.js `.paddle_button` elements get the id in
 * data-custom-data (Paddle.js reads the attribute when the button is clicked).
 *
 * Exposes window.BetterRewards = { ready, getClickId(), getReferral(), getPromotionCode(),
 * identify() }. Never throws.
 *
 * `identify(userId, { signup })` tells the instance who holds the click, at sign-up or sign-in:
 * the user counts for the partner in Analytics, and when your app buys in the App Store or Google
 * Play with the same user id, the purchase is credited to the partner too.
 */

type PromotionCode = { code: string; id: string };

type Referral = {
  partner: { name: string };
  discount: {
    percentOff: number;
    duration: "once" | "forever" | "repeating";
    months: number | null;
  } | null;
  promotionCode: PromotionCode | null;
};

type BetterRewardsApi = {
  ready: Promise<string | null>;
  getClickId(): string | null;
  /** The referring partner's display name and the program's customer discount, if any. */
  getReferral(): Promise<Referral | null>;
  getPromotionCode(): Promise<PromotionCode | null>;
  /**
   * Tells the instance who holds this browser's click: your own user id, at sign-up (`signup:
   * true`) or sign-in. Resolves to `{ bound }`, or null when there is no referral or the request
   * failed.
   */
  identify(userId: string, options?: { signup?: boolean }): Promise<{ bound: boolean } | null>;
};

declare global {
  interface Window {
    BetterRewards?: BetterRewardsApi;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const REQUEST_TIMEOUT_MS = 2000;
/** The instance's own GET /api/track/attribution response; only its shape is checked. */
const isReferral = (data: unknown): data is Referral =>
  isRecord(data) && isRecord(data.partner) && typeof data.partner.name === "string";

(() => {
  if (window.BetterRewards && typeof window.BetterRewards.getClickId === "function") return;
  const current = document.currentScript;
  const script = current instanceof HTMLScriptElement ? current : null;

  // `via`, plus any legacy parameters the instance accepts for old links (data-params="ref").
  const acceptedParams = referralParams(script?.dataset.params);
  const outbound = parseDomainList(script?.dataset.outbound);
  const autoStripe = script?.dataset.stripe !== "false";
  const autoCheckout = script?.dataset.checkout !== "false";
  let clickPolicy: { clickId: string; days: number; firstClick: boolean } | null = null;

  let instanceOrigin: string | null = null;
  try {
    instanceOrigin = script?.dataset.api ?? (script?.src ? new URL(script.src).origin : null);
  } catch {
    instanceOrigin = null;
  }

  function readCookie(): string | null {
    try {
      const match = document.cookie.match(new RegExp(`(?:^|; )${CLICK_COOKIE}=([^;]*)`));
      const value = match?.[1] ? decodeURIComponent(match[1]) : null;
      return isClickId(value) ? value : null;
    } catch {
      return null;
    }
  }

  function cookieString(value: string, maxAgeSeconds: number, domain: string | null): string {
    return [
      `${CLICK_COOKIE}=${encodeURIComponent(value)}`,
      `Max-Age=${maxAgeSeconds}`,
      "Path=/",
      "SameSite=Lax",
      location.protocol === "https:" ? "Secure" : "",
      domain ? `Domain=${domain}` : "",
    ]
      .filter(Boolean)
      .join("; ");
  }

  /** Widest domain the browser accepts (the registrable domain), unless data-domain is set. */
  function writeCookie(value: string, days: number): void {
    try {
      const maxAge = cookieDays(days) * 86_400;
      const configured = script?.dataset.domain?.replace(/^\./, "") ?? null;
      if (configured) {
        document.cookie = cookieString(value, maxAge, configured);
        return;
      }
      const host = location.hostname;
      const isIp = /^[\d.]+$/.test(host) || host.includes(":");
      const parts = host.split(".");
      if (!isIp && parts.length > 1) {
        for (let i = parts.length - 2; i >= 0; i--) {
          const domain = parts.slice(i).join(".");
          document.cookie = cookieString(value, maxAge, domain);
          if (readCookie() === value) return;
        }
      }
      document.cookie = cookieString(value, maxAge, null);
    } catch {
      // Losing one capture is better than breaking the host page.
    }
  }

  /** Stores a click, unless the program keeps the first click and one is already stored. */
  function store(clickId: string, days: number, firstClick: boolean): string {
    const existing = readCookie();
    if (firstClick && existing) {
      if (clickPolicy?.clickId !== existing) {
        clickPolicy = {
          clickId: existing,
          days: existing === clickId ? days : DEFAULT_COOKIE_DAYS,
          firstClick: true,
        };
      }
      return existing;
    }
    writeCookie(clickId, days);
    clickPolicy = { clickId, days, firstClick };
    decoratePricingTables(clickId);
    return clickId;
  }

  async function request(path: string, init?: RequestInit): Promise<unknown> {
    if (!instanceOrigin || typeof fetch !== "function") return null;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;
    try {
      const response = await fetch(`${instanceOrigin}${path}`, {
        ...init,
        credentials: "omit",
        signal: controller?.signal,
      });
      return response.ok ? ((await response.json()) as unknown) : null;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // A single-page app may rewrite the URL without changing it: report each link only once.
  let capturedSearch: string | null = null;

  async function capture(): Promise<string | null> {
    try {
      if (location.search === capturedSearch) return readCookie();
      capturedSearch = location.search;
      const params = new URLSearchParams(location.search);
      const fromLink = params.get(CLICK_PARAM);
      if (isClickId(fromLink)) {
        return store(
          fromLink,
          cookieDays(params.get(CLICK_DAYS_PARAM)),
          params.get(FIRST_CLICK_PARAM) === "1",
        );
      }
      const code = readReferralCode(location.search, acceptedParams);
      if (!code) return readCookie();
      const result = await request("/api/track/click", {
        method: "POST",
        headers: { "content-type": "application/json" },
        keepalive: true,
        body: JSON.stringify({
          code,
          url: location.href,
          referrer: document.referrer || undefined,
        }),
      });
      if (isRecord(result) && isClickId(result.clickId)) {
        return store(
          result.clickId,
          cookieDays(result.cookieDays),
          result.attribution === "first_click",
        );
      }
      return readCookie();
    } catch {
      return null;
    }
  }

  let ready = capture();

  // Client-side routing: capture again when the URL changes without a page load.
  for (const method of ["pushState", "replaceState"] as const) {
    const original = history[method];
    if (typeof original !== "function") continue;
    history[method] = function patched(this: History, ...args: Parameters<History["pushState"]>) {
      const result = original.apply(this, args);
      ready = capture();
      return result;
    };
  }
  window.addEventListener("popstate", () => {
    ready = capture();
  });

  // Tag Stripe Payment Links and <stripe-pricing-table> embeds with the click id so sites using
  // Stripe's hosted checkout need zero server code. Existing non-click ids are preserved.
  function applyPricingTable(el: Element, clickId: string): void {
    const existing = el.getAttribute("client-reference-id");
    if (existing && !isClickId(existing)) return;
    if (existing !== clickId) el.setAttribute("client-reference-id", clickId);
  }

  function decoratePricingTables(clickId: string | null = readCookie()): void {
    if (!autoStripe || !clickId || typeof document.querySelectorAll !== "function") return;
    try {
      for (const el of document.querySelectorAll("stripe-pricing-table")) {
        applyPricingTable(el, clickId);
      }
    } catch {
      // Never break the host page.
    }
  }

  /**
   * The query parameter a provider's hosted checkout link copies into the payment's metadata, or
   * null for any other link. Polar, Creem and Dodo Payments were each checked against a test-mode
   * link: the value reached the checkout session's metadata.
   */
  function checkoutParam(url: URL): string | null {
    if (url.hostname === "buy.stripe.com") return autoStripe ? "client_reference_id" : null;
    if (!autoCheckout) return null;
    const host = url.hostname;
    const path = url.pathname;
    // Polar: buy.polar.sh/polar_cl_…, or the API's /v1/checkout-links/polar_cl_…/redirect.
    if (
      host === "buy.polar.sh" ||
      ((host === "api.polar.sh" || host === "sandbox-api.polar.sh") &&
        path.startsWith("/v1/checkout-links/"))
    ) {
      return "reference_id";
    }
    // Creem: creem.io/payment/prod_… (test mode: /test/product/prod_…).
    if (
      (host === "creem.io" || host === "www.creem.io") &&
      /^\/(test\/)?(payment|product)\/prod_/.test(path)
    ) {
      return `metadata[${CLICK_METADATA_KEY}]`;
    }
    // Dodo Payments: checkout.dodopayments.com/buy/pdt_… (test mode: test.checkout…).
    if (
      (host === "checkout.dodopayments.com" || host === "test.checkout.dodopayments.com") &&
      path.startsWith("/buy/")
    ) {
      return `metadata_${CLICK_METADATA_KEY}`;
    }
    return null;
  }

  // Paddle.js opens its checkout from a `.paddle_button`'s data attributes when it is clicked, so
  // the click id goes into its data-custom-data first. Other custom data is kept.
  function applyPaddleButton(el: Element, clickId: string): void {
    const raw = el.getAttribute("data-custom-data");
    let data: Record<string, unknown> = {};
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed) || Array.isArray(parsed)) return;
      data = parsed;
    }
    const existing = data[CLICK_METADATA_KEY];
    if (existing === clickId || (existing !== undefined && !isClickId(existing))) return;
    el.setAttribute("data-custom-data", JSON.stringify({ ...data, [CLICK_METADATA_KEY]: clickId }));
  }

  // Links to the owner's other domains (data-outbound) get the click id, cookie lifetime and
  // first-click policy; payment providers' hosted checkout links get it in the parameter they
  // keep, just before navigation.
  function decorate(event: Event): void {
    try {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const paddle = autoCheckout ? target.closest(".paddle_button") : null;
      if (paddle) {
        const clickId = readCookie();
        if (clickId) applyPaddleButton(paddle, clickId);
        return;
      }
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const url = new URL(anchor.href, location.href);
      if (url.protocol !== "https:" && url.protocol !== "http:") return;
      const clickId = readCookie();
      if (!clickId) return;

      const param = checkoutParam(url);
      if (param) {
        const existing = url.searchParams.get(param);
        if (existing && !isClickId(existing)) return;
        if (existing === clickId) return;
        url.searchParams.set(param, clickId);
        anchor.href = url.toString();
        return;
      }

      if (outbound.length === 0 || url.hostname === location.hostname) return;
      if (!matchesDomain(url.hostname, outbound)) return;
      const policy = clickPolicy?.clickId === clickId ? clickPolicy : null;
      const days = String(policy?.days ?? DEFAULT_COOKIE_DAYS);
      const firstClick = policy?.firstClick ? "1" : "0";
      if (
        url.searchParams.get(CLICK_PARAM) === clickId &&
        url.searchParams.get(CLICK_DAYS_PARAM) === days &&
        url.searchParams.get(FIRST_CLICK_PARAM) === firstClick
      ) {
        return;
      }
      url.searchParams.set(CLICK_PARAM, clickId);
      url.searchParams.set(CLICK_DAYS_PARAM, days);
      url.searchParams.set(FIRST_CLICK_PARAM, firstClick);
      anchor.href = url.toString();
    } catch {
      // Never get in the way of a navigation.
    }
  }
  if (outbound.length > 0 || autoStripe || autoCheckout) {
    for (const type of ["mousedown", "touchstart", "keydown", "click", "auxclick", "contextmenu"]) {
      document.addEventListener(type, decorate, { capture: true, passive: true });
    }
  }
  if (autoStripe) {
    decoratePricingTables();
    void ready.then((id) => {
      if (id) decoratePricingTables(id);
    });
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => decoratePricingTables(), { once: true });
    }
    if (typeof MutationObserver === "function" && document.documentElement) {
      try {
        const observer = new MutationObserver((mutations) => {
          const clickId = readCookie();
          if (!clickId) return;
          for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
              if (!(node instanceof Element)) continue;
              if (node.tagName?.toLowerCase() === "stripe-pricing-table") {
                applyPricingTable(node, clickId);
              } else if (typeof node.querySelectorAll === "function") {
                for (const table of node.querySelectorAll("stripe-pricing-table")) {
                  applyPricingTable(table, clickId);
                }
              }
            }
          }
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });
      } catch {
        // Ignore observer errors on non-standard DOMs.
      }
    }
  }

  let referral: { clickId: string; value: Promise<Referral | null> } | null = null;

  async function fetchReferral(clickId: string): Promise<Referral | null> {
    const data = await request(`/api/track/attribution?id=${encodeURIComponent(clickId)}`);
    return isReferral(data) ? data : null;
  }

  window.BetterRewards = {
    get ready() {
      return ready;
    },
    getClickId: readCookie,
    async getReferral() {
      const clickId = (await ready) ?? readCookie();
      if (!clickId) return null;
      if (referral?.clickId !== clickId) referral = { clickId, value: fetchReferral(clickId) };
      return referral.value;
    },
    async getPromotionCode() {
      const info = await window.BetterRewards?.getReferral();
      const promo = info?.promotionCode;
      return isRecord(promo) && typeof promo.code === "string" && typeof promo.id === "string"
        ? { code: promo.code, id: promo.id }
        : null;
    },
    async identify(userId, options) {
      const id = typeof userId === "string" ? userId.trim() : "";
      const clickId = (await ready) ?? readCookie();
      if (!id || id.length > 128 || !clickId) return null;
      const data = await request("/api/track/identify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          attributionId: clickId,
          userId: id,
          platform: "web",
          ...(options?.signup ? { signup: true } : {}),
        }),
      });
      return isRecord(data) && typeof data.bound === "boolean" ? { bound: data.bound } : null;
    },
  };
})();
