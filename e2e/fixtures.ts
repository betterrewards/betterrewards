import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import { closeDatabase } from "../apps/app/src/server/db/index";
import {
  commissionSummary,
  commissionsWithClicks,
  connect,
  type Database,
  payoutSettings,
  providerEvents,
} from "./support/db";
import { env } from "./support/env";
import { signInWithMagicLink } from "./support/auth";
import { type Mailbox, mailbox } from "./support/mail";
import { resetInstance, seedOwner } from "./support/seed";

type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

/**
 * The sandbox suites reach the instance through a public tunnel (its APP_URL, so the providers'
 * webhooks arrive). Pages loaded through it are slow enough to time out or to be typed into before
 * React hydrates. When the stack script exports E2E_LOCAL_APP_URL, the browser's requests for the
 * instance are answered from the local port instead (same URL and cookies for the page); otherwise
 * full navigations to the instance wait for the network to settle. Local stacks skip both.
 */
async function settleInstancePages(context: BrowserContext): Promise<void> {
  const instance = new URL(env.appUrl);
  if (instance.hostname === "localhost" || instance.hostname === "127.0.0.1") return;
  const local = process.env.E2E_LOCAL_APP_URL;
  if (local) {
    await context.route(
      (url) => url.origin === instance.origin,
      async (route) => {
        const url = new URL(route.request().url());
        const headers = await route.request().allHeaders();
        delete headers.host;
        // Routed requests lose Sec-Fetch-Site, which the instance's same-origin check reads.
        if (!headers.origin || headers.origin === instance.origin) {
          headers["sec-fetch-site"] = "same-origin";
        }
        const response = await route.fetch({
          url: new URL(`${url.pathname}${url.search}`, local).toString(),
          headers,
          maxRedirects: 0,
        });
        await route.fulfill({ response });
      },
    );
    return;
  }
  context.on("page", (page) => {
    const goto = page.goto.bind(page);
    page.goto = async (url, options) => {
      const response = await goto(url, options);
      if (new URL(page.url()).origin === instance.origin) {
        await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
      }
      return response;
    };
  });
}

type WorkerFixtures = {
  /** Waits for instance pages to hydrate when the stack is reached through a tunnel. */
  settleTunnelPages: void;
  /** The stack's database (typed reads in support/db.ts, seeding in support/seed.ts). */
  db: Database;
  /** The stack's Mailpit inbox. */
  mail: Mailbox;
  /** Signed-in browser state per email, reused across tests until the instance is reset. */
  sessions: Map<string, StorageState>;
};

type TestFixtures = {
  /** A page signed in as `email` (magic link the first time, saved session after). */
  signedIn: (email: string) => Promise<Page>;
  /**
   * Reset the instance before each test (the app project's option): every test then starts
   * from an empty instance with only its owner, and none sees another's data.
   */
  freshInstance: boolean;
  /** The instance owner's user id (created by the reset when `freshInstance` is on). */
  ownerId: string;
  /** On failure, attaches the ledger and provider events to the report. */
  diagnostics: void;
};

export const test = base.extend<TestFixtures, WorkerFixtures>({
  db: [
    async ({}, use) => {
      const db = connect(env.databaseUrl);
      await use(db);
      await closeDatabase(db);
    },
    { scope: "worker" },
  ],
  mail: [async ({}, use) => use(mailbox(env.mailpitUrl)), { scope: "worker" }],
  settleTunnelPages: [
    async ({ browser }, use) => {
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (options) => {
        const context = await newContext(options);
        await settleInstancePages(context);
        return context;
      };
      await use();
    },
    { scope: "worker", auto: true },
  ],
  sessions: [async ({}, use) => use(new Map()), { scope: "worker" }],

  signedIn: async ({ browser, mail, sessions }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (email) => {
      const saved = sessions.get(email);
      const context = await browser.newContext(saved ? { storageState: saved } : {});
      contexts.push(context);
      const page = await context.newPage();
      if (!saved) {
        await signInWithMagicLink(page, mail, email);
        sessions.set(email, await context.storageState());
      }
      return page;
    });
    for (const context of contexts) await context.close();
  },

  freshInstance: [false, { option: true }],
  ownerId: [
    async ({ db, mail, sessions, freshInstance }, use) => {
      if (!freshInstance) {
        await use(await seedOwner(db));
        return;
      }
      await resetInstance(db);
      await mail.clear();
      sessions.clear();
      await use(await seedOwner(db));
    },
    { auto: true },
  ],

  diagnostics: [
    async ({ db }, use, testInfo) => {
      await use();
      if (testInfo.status === testInfo.expectedStatus) return;
      const state = {
        commissions: await commissionSummary(db),
        commissionsWithClicks: await commissionsWithClicks(db),
        payoutSettings: await payoutSettings(db),
        stripeEvents: await providerEvents(db, "stripe"),
        revenueCatEvents: await providerEvents(db, "revenuecat"),
      };
      await testInfo.attach("ledger-and-events.json", {
        body: JSON.stringify(state, null, 2),
        contentType: "application/json",
      });
    },
    { auto: true },
  ],
});

export { expect };
