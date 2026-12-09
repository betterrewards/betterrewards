import { billingProviderSchema } from "@betterrewards/protocol";
import { describe, expect, it } from "vitest";
import { isReady } from "~/server/billing/connector";
import { billingConnector, billingConnectors, perProvider } from "~/server/billing/connectors";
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
      apple_iap: ["ios"],
      google_play: ["android"],
      revenuecat: ["ios", "android"],
    });
    expect(perProvider((connector) => connector.tracking)).toEqual({
      stripe: "web",
      apple_iap: "app",
      google_play: "app",
      revenuecat: "app",
    });
  });

  it("schedules, drains and handles every connector's reconciliation queue", () => {
    const syncQueues = billingConnectors().flatMap((connector) =>
      connector.sync ? [connector.sync.queue] : [],
    );
    expect(syncQueues).toEqual(["apple-iap-sync", "google-play-sync"]);
    const schedules = jobSchedules(scheduleEnvSchema.parse({}), { appUrl: undefined });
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
});
