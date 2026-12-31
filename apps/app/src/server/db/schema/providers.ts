import type { BillingProvider } from "../../../lib/provider-ids";
import { sql } from "drizzle-orm";
import { type AnyPgColumn, check } from "drizzle-orm/pg-core";

// Provider ids are text with a CHECK rather than Postgres enums: adding a provider changes a
// constraint, never a type, and every provider column is declared the same way.

/** Billing providers an instance connects: `BillingProvider` (lib/provider-ids.ts). */
export const BILLING_PROVIDER_IDS = [
  "stripe",
  "paddle",
  "polar",
  "creem",
  "dodo",
  "waffo",
  "app_store",
  "google_play",
  "revenuecat",
] as const;
/** The billing providers that are app stores, with a catalog to import and offers to manage. */
export const STORE_PROVIDER_IDS = ["app_store", "google_play"] as const;
/** API payout providers. */
export const PAYOUT_PROVIDER_IDS = ["paypal", "wise"] as const;
/** How a payout is sent: by the owner by hand, or through a payout provider. */
export const PAYOUT_CHANNELS = ["manual", ...PAYOUT_PROVIDER_IDS] as const;

// The list above is the protocol's, exactly: a provider added there fails the typecheck here.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const billingProvidersMatchProtocol: Same<(typeof BILLING_PROVIDER_IDS)[number], BillingProvider> =
  true;
void billingProvidersMatchProtocol;
const storeProvidersAreBillingProviders: (typeof STORE_PROVIDER_IDS)[number] extends BillingProvider
  ? true
  : false = true;
void storeProvidersAreBillingProviders;

/** A CHECK that `column` holds one of `values` (the database's side of a text enum). */
export function oneOf(name: string, column: AnyPgColumn, values: readonly string[]) {
  const list = values.map((value) => `'${value}'`).join(", ");
  return check(name, sql`${column} in (${sql.raw(list)})`);
}
