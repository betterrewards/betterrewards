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

type WorkerFixtures = {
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
