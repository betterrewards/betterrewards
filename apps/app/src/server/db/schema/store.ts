import { sql } from "drizzle-orm";
import {
  check,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createdAt, minorUnits, timestamptz, updatedAt } from "./columns";
import { programs } from "./programs";
import { oneOf, STORE_PROVIDER_IDS } from "./providers";
import { tenantId, tenantPolicy, tenantReference, tenantScoped } from "./tenants";

/**
 * Subscriptions imported from the App Store (App Store Connect API) and Google Play (one row per
 * base plan). The web payment provider's catalog is in web_products / web_prices.
 */
export const storeProducts = pgTable(
  "store_products",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    provider: text("provider", { enum: STORE_PROVIDER_IDS }).notNull(),
    /** App Store product id, or the Play subscription's product id. */
    productId: text("product_id").notNull(),
    /** Play base plan id; empty for the App Store. */
    basePlanId: text("base_plan_id").notNull().default(""),
    name: text("name").notNull(),
    /** App Store subscription group, or the Play subscription (for grouping in the UI). */
    groupName: text("group_name"),
    /** ISO 8601 billing period (P1W, P1M, P1Y…); null when the store reports none (e.g. prepaid). */
    billingPeriod: text("billing_period"),
    /** A price for display, in minor units of `referenceCurrency` (US when sold there). */
    referencePriceMinor: minorUnits("reference_price_minor"),
    referenceCurrency: text("reference_currency"),
    /** App Store Connect resource id, needed to manage the subscription's offers. */
    externalRef: text("external_ref"),
    /** Still listed in the store (and not removed from sale) at the last import. */
    active: boolean("active").notNull().default(true),
    importedAt: timestamptz("imported_at").notNull().defaultNow(),
  },
  (table) => [
    tenantPolicy(table),
    unique("store_products_tenant_id_unique").on(table.tenantId, table.id),
    oneOf("store_products_provider", table.provider, STORE_PROVIDER_IDS),
    uniqueIndex("store_products_identity").on(
      table.provider,
      table.productId,
      table.basePlanId,
      table.tenantId,
    ),
  ],
);

/**
 * Store products a program pays on, and can discount. No rows for a store = every product of that
 * store is commissionable (as before the catalog existed) and nothing is discounted there.
 */
export const programStoreProducts = pgTable(
  "program_store_products",
  {
    tenantId: tenantId(),
    programId: text("program_id").notNull(),
    storeProductId: text("store_product_id").notNull(),
    /**
     * The product referred customers buy instead. App Store with `createOffer`: a product at the
     * same price, whose introductory offer carries the program's discount. Either store without
     * it: a product the owner already sells at a lower price. Null = none.
     */
    referralProductId: text("referral_product_id"),
    /**
     * Whether the instance makes the program's discount an offer in the store. False = it makes
     * none: referred customers buy the cheaper `referralProductId`, or pay the regular price.
     */
    createOffer: boolean("create_offer").notNull().default(true),
  },
  (table) => [
    ...tenantScoped("program_store_products", table),
    tenantReference(
      "program_store_products_referral_product_fk",
      table,
      table.referralProductId,
      storeProducts,
    ).onDelete("set null"),
    tenantReference(
      "program_store_products_store_product_fk",
      table,
      table.storeProductId,
      storeProducts,
    ).onDelete("cascade"),
    tenantReference("program_store_products_program_fk", table, table.programId, programs).onDelete(
      "cascade",
    ),
    primaryKey({ columns: [table.programId, table.storeProductId] }),
    index("program_store_products_referral_idx").on(table.referralProductId),
  ],
);

export const storeOfferStatus = pgEnum("store_offer_status", [
  /** Waiting for the sync job. */
  "pending",
  /** Live in the store. */
  "active",
  /** The store refused or the credentials cannot write; `message` says why. Retried on resync. */
  "failed",
  /** These terms cannot be expressed in this store (e.g. a discount without end). */
  "unsupported",
  /** Taken down (product deselected, discount removed or program closed). */
  "removed",
]);

/** What the instance created in a store for one product of a program, and its state. */
export const programStoreOffers = pgTable(
  "program_store_offers",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    programId: text("program_id").notNull(),
    /** The product the program discounts (the App Store referral product carries the offer). */
    storeProductId: text("store_product_id").notNull(),
    provider: text("provider", { enum: STORE_PROVIDER_IDS }).notNull(),
    status: storeOfferStatus("status").notNull().default("pending"),
    /** The product the offer lives on: the App Store referral product, or the Play product. */
    targetProductId: text("target_product_id"),
    targetBasePlanId: text("target_base_plan_id"),
    /** Google Play offer id. */
    externalOfferId: text("external_offer_id"),
    /** App Store introductory offer ids this instance created, one per territory. */
    externalIds: jsonb("external_ids").$type<string[]>().notNull().default([]),
    /** The terms the offer was made with. */
    discountBps: integer("discount_bps"),
    discountPeriods: integer("discount_periods"),
    /** Per-store facts for the admin: territories priced, skipped or with another offer. */
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    message: text("message"),
    syncedAt: timestamptz("synced_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    ...tenantScoped("program_store_offers", table),
    tenantReference(
      "program_store_offers_store_product_fk",
      table,
      table.storeProductId,
      storeProducts,
    ).onDelete("cascade"),
    tenantReference("program_store_offers_program_fk", table, table.programId, programs).onDelete(
      "cascade",
    ),
    oneOf("program_store_offers_provider", table.provider, STORE_PROVIDER_IDS),
    uniqueIndex("program_store_offers_product").on(table.programId, table.storeProductId),
    check(
      "program_store_offers_discount",
      sql`${table.discountBps} is null or ${table.discountBps} between 1 and 10000`,
    ),
  ],
);
