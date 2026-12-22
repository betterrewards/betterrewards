import type { BillingPlatform, BillingProvider } from "../../lib/provider-ids";
import { eq } from "drizzle-orm";
import type { Database } from "../db/index";
import { billingProviderPlatforms } from "../db/schema/index";
import { recordAudit } from "../services/audit";
import { ServiceError } from "../services/errors";
import { billingProviderInfo, perBillingProvider } from "../../lib/billing-providers";

export const BILLING_PLATFORMS: readonly BillingPlatform[] = ["web", "ios", "android"];

const PLATFORM_SET = new Set<string>(BILLING_PLATFORMS);

export function normalizeBillingPlatforms(input: readonly string[]): BillingPlatform[] {
  const selected = new Set(input.filter((item): item is BillingPlatform => PLATFORM_SET.has(item)));
  return BILLING_PLATFORMS.filter((platform) => selected.has(platform));
}

/** Used until an owner picks platforms, and for connections created before platform reporting. */
export function defaultBillingPlatforms(provider: BillingProvider): BillingPlatform[] {
  return [...billingProviderInfo(provider).defaultPlatforms];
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

/** Every provider's platforms in one query, for capability snapshots and setup pages. */
export async function readBillingPlatformsMap(
  db: Database,
): Promise<Record<BillingProvider, BillingPlatform[]>> {
  const rows = await db
    .select({
      provider: billingProviderPlatforms.provider,
      platforms: billingProviderPlatforms.platforms,
    })
    .from(billingProviderPlatforms);
  return perBillingProvider((provider) => {
    const row = rows.find((candidate) => candidate.provider === provider);
    const platforms = normalizeBillingPlatforms(row?.platforms ?? []);
    return platforms.length > 0 ? platforms : defaultBillingPlatforms(provider);
  });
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
      target: [billingProviderPlatforms.tenantId, billingProviderPlatforms.provider],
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
