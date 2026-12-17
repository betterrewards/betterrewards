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
  tagName: string;
  className = "";
  attributes = new Map<string, string>();
  constructor(tagName = "DIV") {
    this.tagName = tagName;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  querySelectorAll(): FakeElement[] {
    return [];
  }
  closest(selector: string): FakeElement | null {
    if (selector === ".paddle_button") {
      return this.className.split(" ").includes("paddle_button") ? this : null;
    }
    return selector === "a[href]" && this instanceof FakeAnchorElement ? this : null;
  }
}

class FakeAnchorElement extends FakeElement {
  href: string;
  constructor(href: string) {
    super("A");
    this.href = href;
  }
}

type BetterRewardsGlobal = {
  ready: Promise<string | null>;
  getClickId(): string | null;
  getReferral(): Promise<unknown>;
  getPromotionCode(): Promise<unknown>;
  identify(userId: string, options?: { signup?: boolean }): Promise<{ bound: boolean } | null>;
};

type BrowserHarness = {
  cookies: Map<string, string>;
  cookieWrites: string[];
  pricingTables: FakeElement[];
  windowObj: {
    BetterRewards?: BetterRewardsGlobal;
    addEventListener: (type: string, listener: (event: Event) => void) => void;
  };
  dispatchDocEvent: (type: string, target: FakeElement) => void;
  addPricingTable: (el: FakeElement) => void;
};

function setupBrowser(options: {
  url: string;
  scriptSrc?: string;
  dataset?: Record<string, string | undefined>;
  initialCookies?: Record<string, string>;
  pricingTables?: FakeElement[];
  referrer?: string;
  fetchImpl?: typeof fetch;
}): BrowserHarness {
  const parsed = new URL(options.url);
  const cookies = new Map<string, string>(Object.entries(options.initialCookies ?? {}));
  const cookieWrites: string[] = [];
  const docListeners = new Map<string, Array<(event: Event) => void>>();
  const pricingTables = [...(options.pricingTables ?? [])];
  const observerCallbacks: Array<(mutations: Array<{ addedNodes: FakeElement[] }>) => void> = [];

  class FakeMutationObserver {
    callback: (mutations: Array<{ addedNodes: FakeElement[] }>) => void;
    constructor(callback: (mutations: Array<{ addedNodes: FakeElement[] }>) => void) {
      this.callback = callback;
    }
    observe() {
      observerCallbacks.push(this.callback);
    }
    disconnect() {}
  }

  const script = new FakeScriptElement(
    options.scriptSrc ?? "https://rewards.example.com/v1/br.js",
    options.dataset,
  );

  const documentObj = {
    currentScript: script,
    referrer: options.referrer ?? "",
    readyState: "complete",
    documentElement: new FakeElement("HTML"),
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
    querySelectorAll(selector: string): FakeElement[] {
      return selector === "stripe-pricing-table" ? pricingTables : [];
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
  vi.stubGlobal("MutationObserver", FakeMutationObserver);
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
    pricingTables,
    windowObj,
    dispatchDocEvent(type: string, target: FakeElement) {
      for (const listener of docListeners.get(type) ?? []) {
        listener({ target } as unknown as Event);
      }
    },
    addPricingTable(el: FakeElement) {
      pricingTables.push(el);
      for (const cb of observerCallbacks) {
        cb([{ addedNodes: [el] }]);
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

  it("stores ?betterrewards_referral directly and preserves an existing click on first-click programs", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const browser = setupBrowser({
      url: `https://acme.com/?betterrewards_referral=${clickB}&br_days=30&br_first=1`,
      initialCookies: { betterrewards_referral: clickA },
      fetchImpl: fetchSpy,
    });

    await import("../src/snippet");
    const api = browser.windowObj.BetterRewards;
    expect(await api?.ready).toBe(clickA);
    expect(api?.getClickId()).toBe(clickA);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(browser.cookieWrites).toHaveLength(0);
  });

  it("identifies the signed-up user with this browser's click", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fetchMock: typeof fetch = async (input, init) => {
      calls.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      return new Response(JSON.stringify({ ok: true, attributionId: clickA, bound: true }), {
        status: 200,
      });
    };
    const browser = setupBrowser({
      url: "https://app.acme.com/signup",
      initialCookies: { betterrewards_referral: clickA },
      fetchImpl: fetchMock,
    });

    await import("../src/snippet");
    const api = browser.windowObj.BetterRewards;
    expect(await api?.identify("  user-42 ", { signup: true })).toEqual({ bound: true });
    expect(calls).toEqual([
      {
        url: "https://rewards.example.com/api/track/identify",
        body: { attributionId: clickA, userId: "user-42", platform: "web", signup: true },
      },
    ]);
    expect(await api?.identify("")).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("identifies no one without a referral", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const browser = setupBrowser({ url: "https://app.acme.com/signup", fetchImpl: fetchSpy });

    await import("../src/snippet");
    expect(await browser.windowObj.BetterRewards?.identify("user-42")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reads legacy data-params and fetches cached referral + promotion code", async () => {
    const requestedUrls: string[] = [];
    const fetchMock: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url.endsWith("/api/track/click")) {
        return new Response(JSON.stringify({ clickId: clickA, cookieDays: 90 }), { status: 200 });
      }
      if (url.includes("/api/track/attribution")) {
        return new Response(
          JSON.stringify({
            partner: { name: "Alice" },
            discount: { percentOff: 20, duration: "once", months: null },
            promotionCode: { code: "ALICE20", id: "promo_123" },
          }),
          { status: 200 },
        );
      }
      return new Response(null, { status: 404 });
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
    // Both getReferral() and getPromotionCode() share the single cached GET /api/track/attribution call.
    expect(requestedUrls.filter((u) => u.includes("/api/track/attribution"))).toHaveLength(1);
  });

  it("decorates outbound links matching data-outbound and ignores unrelated domains", async () => {
    const browser = setupBrowser({
      url: "https://acme.com/",
      dataset: { outbound: "app.acme.example.com" },
      initialCookies: { betterrewards_referral: clickA },
    });

    await import("../src/snippet");
    await browser.windowObj.BetterRewards?.ready;

    const matchingLink = new FakeAnchorElement("https://eu.app.acme.example.com/signup?plan=pro");
    const externalLink = new FakeAnchorElement("https://other.example.com/docs");

    browser.dispatchDocEvent("click", matchingLink);
    browser.dispatchDocEvent("click", externalLink);

    expect(matchingLink.href).toBe(
      `https://eu.app.acme.example.com/signup?plan=pro&betterrewards_referral=${clickA}&br_days=90&br_first=0`,
    );
    expect(externalLink.href).toBe("https://other.example.com/docs");
  });

  it("carries the captured attribution window and first-click policy to outbound links", async () => {
    const browser = setupBrowser({
      url: `https://acme.com/?betterrewards_referral=${clickB}&br_days=30&br_first=1`,
      dataset: { outbound: "app.acme.example.com" },
      initialCookies: { betterrewards_referral: clickB },
    });

    await import("../src/snippet");
    expect(await browser.windowObj.BetterRewards?.ready).toBe(clickB);

    const matchingLink = new FakeAnchorElement(
      `https://app.acme.example.com/signup?betterrewards_referral=${clickA}&br_days=90&br_first=0`,
    );
    browser.dispatchDocEvent("click", matchingLink);
    browser.dispatchDocEvent("click", matchingLink);

    expect(matchingLink.href).toBe(
      `https://app.acme.example.com/signup?betterrewards_referral=${clickB}&br_days=30&br_first=1`,
    );
  });

  it("uses server-provided attribution settings for outbound links", async () => {
    const fetchMock: typeof fetch = async () =>
      new Response(
        JSON.stringify({ clickId: clickA, cookieDays: 45, attribution: "first_click" }),
        { status: 200 },
      );
    const browser = setupBrowser({
      url: "https://acme.com/?via=alice",
      dataset: { outbound: "app.acme.example.com" },
      fetchImpl: fetchMock,
    });

    await import("../src/snippet");
    expect(await browser.windowObj.BetterRewards?.ready).toBe(clickA);

    const matchingLink = new FakeAnchorElement("https://app.acme.example.com/signup");
    browser.dispatchDocEvent("click", matchingLink);

    expect(matchingLink.href).toBe(
      `https://app.acme.example.com/signup?betterrewards_referral=${clickA}&br_days=45&br_first=1`,
    );
  });

  it("keeps first-click semantics when a later click does not replace the cookie", async () => {
    const browser = setupBrowser({
      url: `https://acme.com/?betterrewards_referral=${clickB}&br_days=30&br_first=1`,
      dataset: { outbound: "app.acme.example.com" },
      initialCookies: { betterrewards_referral: clickA },
    });

    await import("../src/snippet");
    expect(await browser.windowObj.BetterRewards?.ready).toBe(clickA);

    const matchingLink = new FakeAnchorElement("https://app.acme.example.com/signup");
    browser.dispatchDocEvent("click", matchingLink);

    expect(matchingLink.href).toBe(
      `https://app.acme.example.com/signup?betterrewards_referral=${clickA}&br_days=90&br_first=1`,
    );
  });

  it("automatically tags Stripe Payment Links and preserves custom client_reference_id", async () => {
    const browser = setupBrowser({
      url: "https://acme.com/pricing",
      initialCookies: { betterrewards_referral: clickA },
    });

    await import("../src/snippet");
    await browser.windowObj.BetterRewards?.ready;

    const paymentLink = new FakeAnchorElement("https://buy.stripe.com/test_123");
    const staleLink = new FakeAnchorElement(
      `https://buy.stripe.com/test_456?client_reference_id=${clickB}`,
    );
    const customLink = new FakeAnchorElement(
      "https://buy.stripe.com/test_789?client_reference_id=user_42",
    );

    browser.dispatchDocEvent("click", paymentLink);
    browser.dispatchDocEvent("click", staleLink);
    browser.dispatchDocEvent("click", customLink);

    expect(paymentLink.href).toBe(`https://buy.stripe.com/test_123?client_reference_id=${clickA}`);
    expect(staleLink.href).toBe(`https://buy.stripe.com/test_456?client_reference_id=${clickA}`);
    expect(customLink.href).toBe("https://buy.stripe.com/test_789?client_reference_id=user_42");
  });

  it("automatically sets client-reference-id on static and dynamically mounted stripe-pricing-table", async () => {
    const existingTable = new FakeElement("STRIPE-PRICING-TABLE");
    const customTable = new FakeElement("STRIPE-PRICING-TABLE");
    customTable.setAttribute("client-reference-id", "user_42");

    const fetchMock: typeof fetch = async () =>
      new Response(JSON.stringify({ clickId: clickA, cookieDays: 90 }), { status: 200 });

    const browser = setupBrowser({
      url: "https://acme.com/pricing?via=alice",
      pricingTables: [existingTable, customTable],
      fetchImpl: fetchMock,
    });

    await import("../src/snippet");
    expect(await browser.windowObj.BetterRewards?.ready).toBe(clickA);

    expect(existingTable.getAttribute("client-reference-id")).toBe(clickA);
    expect(customTable.getAttribute("client-reference-id")).toBe("user_42");

    const dynamicTable = new FakeElement("STRIPE-PRICING-TABLE");
    browser.addPricingTable(dynamicTable);
    expect(dynamicTable.getAttribute("client-reference-id")).toBe(clickA);
  });

  it("tags Polar, Creem and Dodo Payments checkout links with the parameter each keeps", async () => {
    const browser = setupBrowser({
      url: "https://acme.com/pricing",
      initialCookies: { betterrewards_referral: clickA },
    });

    await import("../src/snippet");
    await browser.windowObj.BetterRewards?.ready;

    const links = {
      polar: new FakeAnchorElement("https://buy.polar.sh/polar_cl_abc"),
      polarSandbox: new FakeAnchorElement(
        "https://sandbox-api.polar.sh/v1/checkout-links/polar_cl_abc/redirect",
      ),
      polarOwnReference: new FakeAnchorElement(
        "https://buy.polar.sh/polar_cl_abc?reference_id=order_9",
      ),
      polarApi: new FakeAnchorElement("https://api.polar.sh/v1/products"),
      creem: new FakeAnchorElement("https://creem.io/payment/prod_123?theme=dark"),
      creemTest: new FakeAnchorElement("https://www.creem.io/test/product/prod_123"),
      creemSite: new FakeAnchorElement("https://creem.io/pricing"),
      dodo: new FakeAnchorElement("https://checkout.dodopayments.com/buy/pdt_123?quantity=1"),
      dodoTest: new FakeAnchorElement("https://test.checkout.dodopayments.com/buy/pdt_123"),
      dodoStale: new FakeAnchorElement(
        `https://checkout.dodopayments.com/buy/pdt_123?metadata_betterrewards_referral=${clickB}`,
      ),
    };
    for (const link of Object.values(links)) browser.dispatchDocEvent("click", link);

    expect(links.polar.href).toBe(`https://buy.polar.sh/polar_cl_abc?reference_id=${clickA}`);
    expect(links.polarSandbox.href).toBe(
      `https://sandbox-api.polar.sh/v1/checkout-links/polar_cl_abc/redirect?reference_id=${clickA}`,
    );
    expect(links.polarOwnReference.href).toBe(
      "https://buy.polar.sh/polar_cl_abc?reference_id=order_9",
    );
    expect(links.polarApi.href).toBe("https://api.polar.sh/v1/products");
    expect(new URL(links.creem.href).searchParams.get("metadata[betterrewards_referral]")).toBe(
      clickA,
    );
    expect(new URL(links.creem.href).searchParams.get("theme")).toBe("dark");
    expect(new URL(links.creemTest.href).searchParams.get("metadata[betterrewards_referral]")).toBe(
      clickA,
    );
    expect(links.creemSite.href).toBe("https://creem.io/pricing");
    expect(links.dodo.href).toBe(
      `https://checkout.dodopayments.com/buy/pdt_123?quantity=1&metadata_betterrewards_referral=${clickA}`,
    );
    expect(links.dodoTest.href).toBe(
      `https://test.checkout.dodopayments.com/buy/pdt_123?metadata_betterrewards_referral=${clickA}`,
    );
    expect(links.dodoStale.href).toBe(
      `https://checkout.dodopayments.com/buy/pdt_123?metadata_betterrewards_referral=${clickA}`,
    );
  });

  it("puts the click id in a Paddle button's custom data and keeps the rest", async () => {
    const browser = setupBrowser({
      url: "https://acme.com/pricing",
      initialCookies: { betterrewards_referral: clickA },
    });

    await import("../src/snippet");
    await browser.windowObj.BetterRewards?.ready;

    const button = new FakeElement("BUTTON");
    button.className = "paddle_button primary";
    const withData = new FakeElement("A");
    withData.className = "paddle_button";
    withData.setAttribute("data-custom-data", JSON.stringify({ plan: "pro" }));
    const ownValue = new FakeElement("BUTTON");
    ownValue.className = "paddle_button";
    ownValue.setAttribute("data-custom-data", JSON.stringify({ betterrewards_referral: "mine" }));
    const broken = new FakeElement("BUTTON");
    broken.className = "paddle_button";
    broken.setAttribute("data-custom-data", "{not json");

    for (const el of [button, withData, ownValue, broken]) browser.dispatchDocEvent("click", el);

    expect(JSON.parse(button.getAttribute("data-custom-data") ?? "null")).toEqual({
      betterrewards_referral: clickA,
    });
    expect(JSON.parse(withData.getAttribute("data-custom-data") ?? "null")).toEqual({
      plan: "pro",
      betterrewards_referral: clickA,
    });
    expect(JSON.parse(ownValue.getAttribute("data-custom-data") ?? "null")).toEqual({
      betterrewards_referral: "mine",
    });
    expect(broken.getAttribute("data-custom-data")).toBe("{not json");
  });

  it('leaves other providers\' checkouts alone when data-checkout="false"', async () => {
    const browser = setupBrowser({
      url: "https://acme.com/pricing",
      dataset: { checkout: "false" },
      initialCookies: { betterrewards_referral: clickA },
    });

    await import("../src/snippet");
    await browser.windowObj.BetterRewards?.ready;

    const polar = new FakeAnchorElement("https://buy.polar.sh/polar_cl_abc");
    const button = new FakeElement("BUTTON");
    button.className = "paddle_button";
    const stripe = new FakeAnchorElement("https://buy.stripe.com/test_123");
    for (const el of [polar, button, stripe]) browser.dispatchDocEvent("click", el);

    expect(polar.href).toBe("https://buy.polar.sh/polar_cl_abc");
    expect(button.getAttribute("data-custom-data")).toBeNull();
    expect(stripe.href).toBe(`https://buy.stripe.com/test_123?client_reference_id=${clickA}`);
  });

  it('skips automatic Stripe decoration when data-stripe="false"', async () => {
    const table = new FakeElement("STRIPE-PRICING-TABLE");
    const browser = setupBrowser({
      url: "https://acme.com/pricing",
      dataset: { stripe: "false" },
      initialCookies: { betterrewards_referral: clickA },
      pricingTables: [table],
    });

    await import("../src/snippet");
    await browser.windowObj.BetterRewards?.ready;

    const paymentLink = new FakeAnchorElement("https://buy.stripe.com/test_123");
    browser.dispatchDocEvent("click", paymentLink);

    expect(paymentLink.href).toBe("https://buy.stripe.com/test_123");
    expect(table.getAttribute("client-reference-id")).toBeNull();
  });
});
