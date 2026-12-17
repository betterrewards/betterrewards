import type { Page, Request } from "@playwright/test";
import { env } from "./env";
import { eventually } from "./poll";

/** The owner's marketing site in the sandbox suites (seedBrand's website). */
export const MERCHANT_SITE = "https://www.saas.example.com/";

/**
 * A referred visit to the owner's site, as a real visitor makes it: the site (served by the test,
 * since it does not exist) loads the instance's snippet and shows `body`, the visitor arrives from
 * the partner's link (`?via=<code>`), and the snippet records the click and stores it in its
 * first-party cookie. Returns that click id.
 */
export async function openReferredMerchantPage(
  page: Page,
  code: string,
  body: string,
): Promise<string> {
  await page.context().route(`${MERCHANT_SITE}**`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><head><meta charset="utf-8">
<script async src="${env.appUrl}/v1/br.js"></script></head><body>${body}</body></html>`,
    }),
  );
  await page.goto(`${MERCHANT_SITE}?via=${encodeURIComponent(code)}`);
  return eventually(
    "the snippet to record the click and store it",
    async () => {
      const cookies = await page.context().cookies(MERCHANT_SITE);
      const value = cookies.find((cookie) => cookie.name === "betterrewards_referral")?.value;
      return value?.startsWith("clk_") ? value : null;
    },
    30_000,
  );
}

/**
 * Clicks the merchant page's checkout link and returns the first request the browser makes for
 * it, so a test can check what the snippet added to the URL before the provider redirects.
 */
export async function clickCheckoutLink(
  page: Page,
  name: string,
  matches: (url: URL) => boolean,
): Promise<URL> {
  const [request] = await Promise.all([
    page.waitForRequest((candidate: Request) => matches(new URL(candidate.url())), {
      timeout: 30_000,
    }),
    page.getByRole("link", { name, exact: true }).click(),
  ]);
  return new URL(request.url());
}
