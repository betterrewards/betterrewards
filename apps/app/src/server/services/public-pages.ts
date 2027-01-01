import type { PayeeMethod } from "@betterrewards/core";
import type { BillingPlatform } from "../../lib/provider-ids";
import type { Database } from "../db/index";
import type { Env } from "../env";
import { BILLING_PLATFORMS } from "../billing/platforms";
import { instanceCapabilities } from "./instance-info";

export type PublicInstanceCapabilities = {
  autoApprove: boolean;
  payoutMethods: readonly PayeeMethod[];
  automatedPayouts: boolean;
  platforms: readonly BillingPlatform[];
};

/** Public-safe summary of how this instance tracks conversions and pays partners. */
export async function readPublicInstanceCapabilities(
  db: Database,
  env: Env,
): Promise<PublicInstanceCapabilities> {
  const snapshot = await instanceCapabilities(db, env);
  const platformSet = new Set<BillingPlatform>();
  for (const integration of snapshot.billing) {
    for (const platform of integration.platforms) platformSet.add(platform);
  }
  const platforms = BILLING_PLATFORMS.filter((platform) => platformSet.has(platform));
  return {
    autoApprove: snapshot.autoApprovePartners,
    payoutMethods: snapshot.payouts.methods,
    automatedPayouts: snapshot.payouts.automatedProviders.length > 0,
    platforms,
  };
}
