import { afterEach, describe, expect, it, vi } from "vitest";

const clickA = "clk_0123456789abcdef0123456789abcdef";
const clickB = "clk_fedcba9876543210fedcba9876543210";

class FakeScriptElement {
  src: string;
  dataset: Record<string, string | undefined>;
  constructor(src: string, dataset: Record<string, string | undefined> = {}) {
    this.src = src;
    this.dataset = dataset;
  }
}

class FakeElement {
  closest(selector: string): FakeElement | null {
    return selector === "a[href]" && this instanceof FakeAnchorElement ? this : null;
  }
}

class FakeAnchorElement extends FakeElement {
  href: string;
  constructor(href: string) {
    super();
    this.href = href;
  }
}

type BetterRewardsGlobal = {
  ready: Promise<string | null>;
  getClickId(): string | null;
  getReferral(): Promise<unknown>;
  getPromotionCode(): Promise<unknown>;
};

type BrowserHarness = {
  cookies: Map<string, string>;
  cookieWrites: string[];
  windowObj: {
    BetterRewards?: BetterRewardsGlobal;
    addEventListener: (type: string, listener: (event: Event) => void) => void;
  };
  dispatchDocEvent: (type: string, target: FakeElement) => void;
};

function setupBrowser(options: {
  url: string;
  scriptSrc?: string;
  dataset?: Record<string, string | undefined>;
  initialCookies?: Record<string, string>;
  referrer?: string;
  fetchImpl?: typeof fetch;
}): BrowserHarness {
  const parsed = new URL(options.url);
  const cookies = new Map<string, string>(Object.entries(options.initialCookies ?? {}));
  const cookieWrites: string[] = [];
  const docListeners = new Map<string, Array<(event: Event) => void>>();

  const script = new FakeScriptElement(
    options.scriptSrc ?? "https://rewards.example.com/v1/br.js",
    options.dataset,
  );

  const documentObj = {
    currentScript: script,
    referrer: options.referrer ?? "",
    get cookie(): string {
      return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    },
    set cookie(raw: string) {
      cookieWrites.push(raw);
      const first = raw.split(";")[0] ?? "";
      const eq = first.indexOf("=");
      if (eq > 0) {
        cookies.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
      }
    },
    addEventListener(type: string, listener: (event: Event) => void) {
      const list = docListeners.get(type) ?? [];
      list.push(listener);
      docListeners.set(type, list);
    },
  };

  const windowObj: BrowserHarness["windowObj"] = {
    addEventListener() {},
  };

  const locationObj = {
    href: parsed.href,
    protocol: parsed.protocol,
    hostname: parsed.hostname,
    search: parsed.search,
  };

  const historyObj = {
    pushState() {},
    replaceState() {},
  };

  vi.stubGlobal("HTMLScriptElement", FakeScriptElement);
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("HTMLAnchorElement", FakeAnchorElement);
  vi.stubGlobal("document", documentObj);
  vi.stubGlobal("window", windowObj);
  vi.stubGlobal("location", locationObj);
  vi.stubGlobal("history", historyObj);
  if (options.fetchImpl) {
    vi.stubGlobal("fetch", options.fetchImpl);
  }

  return {
    cookies,
    cookieWrites,
    windowObj,
    dispatchDocEvent(type: string, target: FakeElement) {
      for (const listener of docListeners.get(type) ?? []) {
        listener({ target } as unknown as Event);
      }
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("@betterrewards/web snippet", () => {
  it("reports ?via= clicks to the instance origin and stores the click cookie", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fetchMock: typeof fetch = async (input, init) => {
      calls.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === "string" ? init.body : "",
      });
      return new Response(
        JSON.stringify({ clickId: clickA, cookieDays: 60, attribution: "last_click" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const browser = setupBrowser({
      url: "https://shop.acme.com/pricing?via=alice",
      referrer: "https://newsletter.example.org/",
      fetchImpl: fetchMock,
    });

    await import("../src/snippet");
    const api = browser.windowObj.BetterRewards;
    expect(api).toBeDefined();
    expect(await api?.ready).toBe(clickA);
    expect(api?.getClickId()).toBe(clickA);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://rewards.example.com/api/track/click");
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      code: "alice",
      url: "https://shop.acme.com/pricing?via=alice",
      referrer: "https://newsletter.example.org/",
    });
    expect(browser.cookieWrites[0]).toContain("Max-Age=5184000");
    expect(browser.cookieWrites[0]).toContain("Domain=acme.com");
  });

  it("stores ?br_click directly and preserves an existing click on first-click programs", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const browser = setupBrowser({
      url: `https://acme.com/?br_click=${clickB}&br_days=30&br_first=1`,
      initialCookies: { br_click: clickA },
      fetchImpl: fetchSpy,
    });

    await import("../src/snippet");
    const api = browser.windowObj.BetterRewards;
    expect(await api?.ready).toBe(clickA);
    expect(api?.getClickId()).toBe(clickA);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(browser.cookieWrites).toHaveLength(0);
  });

  it("reads legacy data-params and fetches cached referral + promotion code", async () => {
    const requestedUrls: string[] = [];
    const fetchMock: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url.endsWith("/api/track/click")) {
        return new Response(JSON.stringify({ clickId: clickA, cookieDays: 90 }), { status: 200 });
      }
      if (url.includes("/api/track/referral")) {
        return new Response(
          JSON.stringify({
            partner: { name: "Alice" },
            discount: { percentOff: 20, duration: "once", months: null },
            promotionCode: { code: "ALICE20", id: "promo_123" },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ code: "ALICE20", id: "promo_123" }), { status: 200 });
    };

    const browser = setupBrowser({
      url: "https://acme.com/?ref=alice",
      dataset: { params: "ref,fpr" },
      fetchImpl: fetchMock,
    });

    await import("../src/snippet");
    const api = browser.windowObj.BetterRewards;
    expect(await api?.ready).toBe(clickA);

    const referral1 = await api?.getReferral();
    const referral2 = await api?.getReferral();
    expect(referral1).toEqual({
      partner: { name: "Alice" },
      discount: { percentOff: 20, duration: "once", months: null },
      promotionCode: { code: "ALICE20", id: "promo_123" },
    });
    expect(referral2).toEqual(referral1);
    expect(await api?.getPromotionCode()).toEqual({ code: "ALICE20", id: "promo_123" });
    expect(requestedUrls.filter((u) => u.includes("/api/track/referral"))).toHaveLength(1);
  });

  it("decorates outbound links matching data-outbound and ignores unrelated domains", async () => {
    const browser = setupBrowser({
      url: "https://acme.com/",
      dataset: { outbound: "app.acme.io" },
      initialCookies: { br_click: clickA },
    });

    await import("../src/snippet");
    await browser.windowObj.BetterRewards?.ready;

    const matchingLink = new FakeAnchorElement("https://eu.app.acme.io/signup?plan=pro");
    const externalLink = new FakeAnchorElement("https://other.example.com/docs");

    browser.dispatchDocEvent("click", matchingLink);
    browser.dispatchDocEvent("click", externalLink);

    expect(matchingLink.href).toBe(`https://eu.app.acme.io/signup?plan=pro&br_click=${clickA}`);
    expect(externalLink.href).toBe("https://other.example.com/docs");
  });
});
