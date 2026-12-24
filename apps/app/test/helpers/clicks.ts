import { createClickId } from "@betterrewards/core";
import { createPostgresAnalyticsStore } from "~/server/analytics/postgres-store";
import type { Database } from "~/server/db/index";
import type { ClickSecretsEnv } from "~/server/tracking/click-ids";

/** What click ids are sealed with where a test has no secret of its own. */
export const CLICK_ENV: ClickSecretsEnv = { AUTH_SECRET: "click-id-test-secret-of-32-chars!!" };

/**
 * A partner's click at a given time, recorded and counted as a real one is. `recordClick` in
 * server/tracking takes what a request says; this takes what is recorded.
 */
export async function clickAt(
  db: Database,
  input: {
    partnerId: string;
    at: Date | string;
    code?: string;
    source?: "snippet" | "short_link" | "code";
    landingUrl?: string;
    referrer?: string;
    channel?: string;
    bot?: boolean;
  },
): Promise<string> {
  const clickId = createClickId();
  await createPostgresAnalyticsStore(db).recordClick({
    clickId,
    partnerId: input.partnerId,
    code: input.code ?? "test",
    source: input.source ?? "snippet",
    landingUrl: input.landingUrl ?? null,
    referrer: input.referrer ?? null,
    channel: input.channel ?? null,
    country: null,
    isBot: input.bot ?? false,
    occurredAt: new Date(input.at),
  });
  return clickId;
}
