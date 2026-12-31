import { billingProviderSchema } from "../../src/lib/provider-ids";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "~/server/db/index";
import { createTestDatabase } from "../helpers/test-db";
import {
  BILLING_PROVIDER_PREFERENCE,
  billingProviderInfo,
  firstBillingProvider,
  isAppOnlyBilling,
  perBillingProvider,
  primaryBillingProvider,
  readyBillingProviders,
} from "~/lib/billing-providers";
import { isReady } from "~/server/billing/connector";
import {
  billingConnector,
  billingConnectorForConversion,
  billingConnectorForQueue,
  billingConnectors,
  isBillingProvider,
  perProvider,
} from "~/server/billing/connectors";
import { queuesAfterRequest } from "~/server/jobs/serverless";
import { QUEUES } from "~/server/queue";
import { isCrossProviderCustomerKey } from "~/server/billing/ledger";
import { defaultBillingPlatforms } from "~/server/billing/platforms";
import type { JobDeps } from "~/server/jobs/index";
import {
  createJobHandlers,
  jobSchedules,
  scheduleEnvSchema,
  TICK_QUEUE_ORDER,
} from "~/server/jobs/index";

describe("billing connector registry", () => {
  it("has one connector per protocol billing provider, in display order", () => {
    expect(billingConnectors().map((connector) => connector.id)).toEqual(
      billingProviderSchema.options,
    );
    for (const provider of billingProviderSchema.options) {
      expect(billingConnector(provider).id).toBe(provider);
    }
  });

  it("keeps each provider's default platforms and tracking proof", () => {
    expect(perProvider((connector) => defaultBillingPlatforms(connector.id))).toEqual({
      stripe: ["web"],
      paddle: ["web"],
      polar: ["web"],
      creem: ["web"],
      dodo: ["web"],
      waffo: ["web"],
      app_store: ["ios"],
      google_play: ["android"],
      revenuecat: ["ios", "android"],
    });
    expect(perProvider((connector) => connector.tracking)).toEqual({
      stripe: "web",
      paddle: "web",
      polar: "web",
      creem: "web",
      dodo: "web",
      waffo: "web",
      app_store: "app",
      google_play: "app",
      revenuecat: "app",
    });
  });

  it("schedules, drains and handles every connector's reconciliation queue", () => {
    const syncQueues = billingConnectors().flatMap((connector) =>
      connector.sync ? [connector.sync.queue] : [],
    );
    expect(syncQueues).toEqual(["app-store-sync", "google-play-sync"]);
    const schedules = jobSchedules(scheduleEnvSchema.parse({}));
    const handlers = createJobHandlers({} as JobDeps);
    for (const queue of syncQueues) {
      expect(schedules.find((schedule) => schedule.queue === queue)?.cron).toBeTruthy();
      expect(TICK_QUEUE_ORDER).toContain(queue);
      expect(handlers[queue]).toBeTypeOf("function");
    }
  });

  it("is ready only when connected and proven", () => {
    expect(isReady({ connected: true, verified: true, mode: "live" })).toBe(true);
    expect(isReady({ connected: true, verified: false, mode: "live" })).toBe(false);
    expect(isReady({ connected: false, verified: true, mode: "sandbox" })).toBe(false);
  });

  it("exposes unified webhook and mobile conversion capabilities on registered connectors", () => {
    for (const connector of billingConnectors()) {
      expect(isBillingProvider(connector.id)).toBe(true);
    }
    // Web providers get their webhook once their provider folder is implemented (Phase 1);
    // every connector that declares one answers the shared `ingest` contract.
    const brokenWebhooks = billingConnectors()
      .filter((connector) => connector.webhook && typeof connector.webhook.ingest !== "function")
      .map((connector) => connector.id);
    expect(brokenWebhooks).toEqual([]);
    for (const provider of ["stripe", "app_store", "google_play", "revenuecat"] as const) {
      expect(billingConnector(provider).webhook).toHaveProperty("ingest");
    }
    expect(isBillingProvider("paypal")).toBe(false);
    expect(billingConnectorForConversion("ios")?.id).toBe("app_store");
    expect(billingConnectorForConversion("android")?.id).toBe("google_play");
  });

  it("builds each connector on its client-safe entry", () => {
    for (const connector of billingConnectors()) {
      const info = billingProviderInfo(connector.id);
      expect(connector).toMatchObject({
        id: info.id,
        label: info.label,
        tracking: info.tracking,
        adminPath: info.adminPath,
      });
      expect(connector.defaultPlatforms).toEqual(info.defaultPlatforms);
    }
  });

  it("gives every provider the same setup actions", () => {
    for (const connector of billingConnectors()) {
      expect(connector.admin).toHaveProperty("view");
      expect(connector.events).toHaveProperty("list");
      // A provider with settings validates them with its own schema.
      expect(connector.admin.save?.input.safeParse({}).success ?? false).toBe(false);
    }
    // What each one offers beyond that is declared, not assumed.
    const offers = perProvider((connector) => ({
      save: Boolean(connector.admin.save),
      disconnect: "disconnect" in connector.admin,
      test: "test" in connector.admin,
      sync: Boolean(connector.sync),
      inbox: Boolean(connector.inbox),
      retry: "retry" in connector.events,
      promotionCodes: "promotionCodes" in connector,
    }));
    expect(offers).toMatchObject({
      stripe: {
        save: true,
        disconnect: false,
        test: true,
        sync: false,
        inbox: true,
        retry: true,
        promotionCodes: true,
      },
      app_store: {
        save: true,
        disconnect: true,
        test: true,
        sync: true,
        inbox: false,
        retry: false,
        promotionCodes: false,
      },
      google_play: {
        save: true,
        disconnect: true,
        test: true,
        sync: true,
        inbox: false,
        retry: false,
        promotionCodes: false,
      },
      revenuecat: {
        save: true,
        disconnect: true,
        test: false,
        sync: false,
        inbox: false,
        retry: false,
        promotionCodes: false,
      },
    });
    // The web providers start scaffolded and gain their webhook/promotion-code capabilities in
    // their own folders; the common setup surface is what the shared UI relies on.
    for (const provider of ["paddle", "polar", "creem", "dodo", "waffo"] as const) {
      expect(offers[provider]).toMatchObject({
        save: true,
        disconnect: true,
        sync: false,
        inbox: false,
      });
    }
  });

  it("works every connector's event inbox from its own queue, with its follow-ups", () => {
    const handlers = createJobHandlers({} as JobDeps);
    for (const connector of billingConnectors()) {
      if (!connector.inbox) continue;
      expect(billingConnectorForQueue(connector.inbox.queue)?.id).toBe(connector.id);
      expect(TICK_QUEUE_ORDER).toContain(connector.inbox.queue);
      expect(handlers[connector.inbox.queue]).toBeTypeOf("function");
      expect(queuesAfterRequest(new Set([connector.inbox.queue]))).toEqual(
        expect.arrayContaining([connector.inbox.queue, ...connector.inbox.followUps]),
      );
    }
    expect(billingConnectorForQueue(QUEUES.stripeEvent)?.id).toBe("stripe");
    expect(billingConnectorForQueue(QUEUES.notification)).toBeUndefined();
  });

  it("prefers providers in one order, whatever is connected", () => {
    expect([...BILLING_PROVIDER_PREFERENCE].toSorted()).toEqual(
      [...billingProviderSchema.options].toSorted(),
    );
    const none = perBillingProvider(() => false);
    expect(primaryBillingProvider(none)).toBe("stripe");
    expect(isAppOnlyBilling(none)).toBe(false);
    const stores = { ...none, app_store: true, google_play: true };
    expect(readyBillingProviders(stores)).toEqual(["app_store", "google_play"]);
    expect(primaryBillingProvider(stores)).toBe("app_store");
    expect(isAppOnlyBilling(stores)).toBe(true);
    expect(primaryBillingProvider({ ...stores, revenuecat: true })).toBe("revenuecat");
    expect(primaryBillingProvider({ ...stores, stripe: true })).toBe("stripe");
    expect(isAppOnlyBilling({ ...stores, stripe: true })).toBe(false);
    expect(firstBillingProvider("web")).toBe("stripe");
    expect(firstBillingProvider("app")).toBe("revenuecat");
    expect(primaryBillingProvider({ ...none, dodo: true, paddle: true })).toBe("paddle");
    expect(primaryBillingProvider({ ...none, creem: true, polar: true })).toBe("polar");
  });

  // The DB-backed half of the conformance contract: against an empty database and an
  // environment with no credentials, every connector reports the same safe defaults
  // through its public surface, so callers never special-case an unconfigured provider.
  describe("against an empty database", () => {
    let db: Database;
    let drop: () => Promise<void>;
    const env = { AUTH_SECRET: "a".repeat(32) };
    const jobs = { send: async () => "job" };

    beforeAll(async () => {
      ({ db, drop } = await createTestDatabase());
    });
    afterAll(async () => {
      await drop?.();
    });

    it("reports not connected and no events through the shared surface", async () => {
      for (const connector of billingConnectors()) {
        const connection = await connector.connection(db, null);
        // Stores report verified once saved, so readiness (connected && verified) is the
        // shared contract: nothing configured must never read as ready.
        expect(connection.connected).toBe(false);
        expect(isReady(connection)).toBe(false);
        expect(["sandbox", "live"]).toContain(connection.mode);
        expect(await connector.events.list(db, 5)).toEqual([]);
      }
    });

    it("renders every setup view offline when nothing is configured", async () => {
      for (const connector of billingConnectors()) {
        const view = await connector.admin.view({
          db,
          env,
          jobs,
          appUrl: "https://example.com",
          canEdit: true,
        });
        expect(view).toBeTypeOf("object");
        expect(JSON.stringify(view)).not.toContain("a".repeat(32));
      }
    });

    it("opens no store API when no store is configured", async () => {
      for (const connector of billingConnectors()) {
        if (!connector.store) continue;
        expect(await connector.store.open(db, env, {})).toBeNull();
      }
    });
  });

  it("detects cross-provider twin customer keys without hardcoding provider names", () => {
    expect(isCrossProviderCustomerKey("rc:orig_123", "apple:orig_123")).toBe(true);
    expect(isCrossProviderCustomerKey("apple:orig_123", "rc:orig_123")).toBe(true);
    expect(isCrossProviderCustomerKey("gplay:tok_old", "gplay:tok_new")).toBe(false);
    expect(isCrossProviderCustomerKey("rc:orig_123", "apple:orig_999")).toBe(false);
    expect(isCrossProviderCustomerKey("cus_123", "apple:cus_123")).toBe(false);
  });
});
