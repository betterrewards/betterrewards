import type { BillingPlatform, BillingProvider } from "@betterrewards/protocol";
import { eq } from "drizzle-orm";
import type { Database } from "../db/index";
import { billingProviderPlatforms } from "../db/schema/index";
import { recordAudit } from "../services/audit";
import { ServiceError } from "../services/errors";

export const BILLING_PLATFORMS: readonly BillingPlatform[] = ["web", "ios", "android"];
export const BILLING_PROVIDERS: readonly BillingProvider[] = [
  "stripe",
  "apple_iap",
  "google_play",
  "revenuecat",
];

/** Used until an owner picks platforms, and for connections created before platform reporting. */
export const DEFAULT_BILLING_PLATFORMS: Record<BillingProvider, readonly BillingPlatform[]> = {
  stripe: ["web"],
  apple_iap: ["ios"],
  google_play: ["android"],
  revenuecat: ["web", "ios", "android"],
};

const PLATFORM_SET = new Set<string>(BILLING_PLATFORMS);

export function normalizeBillingPlatforms(input: readonly string[]): BillingPlatform[] {
  const selected = new Set(input.filter((item): item is BillingPlatform => PLATFORM_SET.has(item)));
  return BILLING_PLATFORMS.filter((platform) => selected.has(platform));
}

export function defaultBillingPlatforms(provider: BillingProvider): BillingPlatform[] {
  return [...DEFAULT_BILLING_PLATFORMS[provider]];
}

/** Reads one provider's platforms; an unset or legacy row falls back to the provider default. */
export async function readBillingPlatforms(
  db: Database,
  provider: BillingProvider,
): Promise<BillingPlatform[]> {
  const [row] = await db
    .select({ platforms: billingProviderPlatforms.platforms })
    .from(billingProviderPlatforms)
    .where(eq(billingProviderPlatforms.provider, provider));
  const platforms = normalizeBillingPlatforms(row?.platforms ?? []);
  return platforms.length > 0 ? platforms : defaultBillingPlatforms(provider);
}

/** All four providers in one query, for capability snapshots and setup pages. */
export async function readBillingPlatformsMap(
  db: Database,
): Promise<Record<BillingProvider, BillingPlatform[]>> {
  const rows = await db
    .select({
      provider: billingProviderPlatforms.provider,
      platforms: billingProviderPlatforms.platforms,
    })
    .from(billingProviderPlatforms);
  const map: Record<BillingProvider, BillingPlatform[]> = {
    stripe: defaultBillingPlatforms("stripe"),
    apple_iap: defaultBillingPlatforms("apple_iap"),
    google_play: defaultBillingPlatforms("google_play"),
    revenuecat: defaultBillingPlatforms("revenuecat"),
  };
  for (const provider of BILLING_PROVIDERS) {
    const row = rows.find((candidate) => candidate.provider === provider);
    const platforms = normalizeBillingPlatforms(row?.platforms ?? []);
    if (platforms.length > 0) map[provider] = platforms;
  }
  return map;
}

export async function saveBillingPlatforms(
  db: Database,
  input: {
    provider: BillingProvider;
    platforms: readonly string[];
    actorUserId: string;
  },
): Promise<BillingPlatform[]> {
  const platforms = normalizeBillingPlatforms(input.platforms);
  if (platforms.length === 0) {
    throw new ServiceError(
      "invalid_platforms",
      "Choose at least one platform (Web, iOS or Android).",
      400,
    );
  }

  await db
    .insert(billingProviderPlatforms)
    .values({ provider: input.provider, platforms })
    .onConflictDoUpdate({
      target: billingProviderPlatforms.provider,
      set: { platforms, updatedAt: new Date() },
    });

  await recordAudit(db, {
    type: "billing_provider.platforms_updated",
    actorUserId: input.actorUserId,
    subjectType: "billing_provider",
    subjectId: input.provider,
    data: { platforms },
  });

  return platforms;
}
