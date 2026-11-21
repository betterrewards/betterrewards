import { CLICK_COOKIE, CLICK_PARAM, isClickId, VIA_PARAM } from "../shared";

/**
 * Browser snippet, served by the instance at /v1/br.js:
 *
 *   <script async src="https://rewards.example.com/v1/br.js"></script>
 *   <script async src="https://rewards.example.com/v1/br.js" data-domain="example.com"></script>
 *
 * On a page opened with ?via=<code> it reports the click to the instance and stores the
 * returned click id in a first-party cookie on the registrable domain, so the signup or
 * checkout page (another subdomain is fine) can read it. Short links arrive with
 * ?br_click=<id> and only need the cookie. Safari limits script-set cookies to 7 days, which is
 * why the click id is written into Stripe at signup/checkout rather than relying on the cookie.
 *
 * Exposes window.BetterRewards = { ready, getClickId(), getPromotionCode() }. Never throws.
 */

type PromotionCode = { code: string; id: string };

type BetterRewardsApi = {
  ready: Promise<string | null>;
  getClickId(): string | null;
  getPromotionCode(): Promise<PromotionCode | null>;
};

declare global {
  interface Window {
    BetterRewards?: BetterRewardsApi;
  }
}

const DEFAULT_COOKIE_DAYS = 7;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const REQUEST_TIMEOUT_MS = 2000;

(() => {
  if (window.BetterRewards && typeof window.BetterRewards.getClickId === "function") return;
  const current = document.currentScript;
  const script = current instanceof HTMLScriptElement ? current : null;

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
      const maxAge = Math.round(Math.min(Math.max(days, 1), 30) * 86_400);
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

  async function capture(): Promise<string | null> {
    try {
      const params = new URLSearchParams(location.search);
      const fromRedirect = params.get(CLICK_PARAM);
      if (isClickId(fromRedirect)) {
        writeCookie(fromRedirect, DEFAULT_COOKIE_DAYS);
        return fromRedirect;
      }
      const code = params.get(VIA_PARAM);
      if (!code || code.length > 64) return readCookie();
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
        const days =
          typeof result.cookieDays === "number" ? result.cookieDays : DEFAULT_COOKIE_DAYS;
        writeCookie(result.clickId, days);
        return result.clickId;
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

  window.BetterRewards = {
    get ready() {
      return ready;
    },
    getClickId: readCookie,
    async getPromotionCode() {
      const clickId = (await ready) ?? readCookie();
      if (!clickId) return null;
      const promo = await request(`/api/track/promotion-code?click=${encodeURIComponent(clickId)}`);
      return isRecord(promo) && typeof promo.code === "string" && typeof promo.id === "string"
        ? { code: promo.code, id: promo.id }
        : null;
    },
  };
})();
