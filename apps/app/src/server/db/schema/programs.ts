import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createdAt, timestamptz, updatedAt } from "./columns";

/** Instance-wide settings: exactly one row (id = 1). */
export const settings = pgTable(
  "settings",
  {
    id: integer("id").primaryKey().default(1),
    businessName: text("business_name").notNull().default(""),
    /** New partner sign-ups are approved without owner review. */
    autoApprovePartners: boolean("auto_approve_partners").notNull().default(false),
    /** Minimum payout per lowercase currency, minor units: { "usd": 5000 }. */
    payoutMinimums: jsonb("payout_minimums")
      .$type<Record<string, number>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Result of the last Stripe permission probe, shown on the setup page. */
    stripePermissions: jsonb("stripe_permissions").$type<Record<string, boolean>>(),
    stripePermissionsCheckedAt: timestamptz("stripe_permissions_checked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [check("settings_singleton", sql`${table.id} = 1`)],
);

export const programStatus = pgEnum("program_status", ["active", "archived"]);
export const rateType = pgEnum("commission_rate_type", ["percent", "flat"]);
export const durationKind = pgEnum("commission_duration_kind", [
  "first_payment",
  "fixed_months",
  "lifetime",
]);
/** Mirrors Stripe Coupon `duration`; "repeating" requires coupon_duration_months. */
export const couponDuration = pgEnum("coupon_duration", ["once", "forever", "repeating"]);

export const programs = pgTable(
  "programs",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    status: programStatus("status").notNull().default("active"),
    isDefault: boolean("is_default").notNull().default(false),
    /** Where short links and the join page send visitors (the SaaS landing page). */
    destinationUrl: text("destination_url").notNull(),
    rateType: rateType("rate_type").notNull(),
    rateBps: integer("rate_bps"),
    rateAmount: integer("rate_amount"),
    rateCurrency: text("rate_currency"),
    durationKind: durationKind("duration_kind").notNull(),
    durationMonths: integer("duration_months"),
    holdDays: integer("hold_days").notNull(),
    attributionWindowDays: integer("attribution_window_days").notNull(),
    /** Customer discount through partner promotion codes (basis points). Null = no discount. */
    discountBps: integer("discount_bps"),
    couponDuration: couponDuration("coupon_duration"),
    couponDurationMonths: integer("coupon_duration_months"),
    /** Stripe Coupon created for this program when it has a discount. */
    stripeCouponId: text("stripe_coupon_id"),
    endsAt: timestamptz("ends_at"),
    /** Shown on the join page and, when listed, in the network directory. */
    description: text("description"),
    /** Published to the connected network's directory (only while the instance is connected). */
    networkListed: boolean("network_listed").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("programs_single_default")
      .on(table.isDefault)
      .where(sql`${table.isDefault}`),
    check(
      "programs_rate_shape",
      sql`(${table.rateType} = 'percent' and ${table.rateBps} between 0 and 10000 and ${table.rateAmount} is null and ${table.rateCurrency} is null)
       or (${table.rateType} = 'flat' and ${table.rateBps} is null and ${table.rateAmount} > 0 and ${table.rateCurrency} ~ '^[a-z]{3}$')`,
    ),
    check(
      "programs_duration_shape",
      sql`(${table.durationKind} = 'fixed_months') = (${table.durationMonths} is not null)
       and (${table.durationMonths} is null or ${table.durationMonths} between 1 and 120)`,
    ),
    check("programs_hold_days", sql`${table.holdDays} between 0 and 365`),
    check("programs_window_days", sql`${table.attributionWindowDays} between 1 and 365`),
    check(
      "programs_discount_shape",
      sql`(${table.discountBps} is null or ${table.discountBps} between 1 and 10000)
       and ((${table.couponDuration} = 'repeating') = (${table.couponDurationMonths} is not null))`,
    ),
  ],
);

/** Stripe Products a program pays on. No rows = every product. */
export const programEligibleProducts = pgTable(
  "program_eligible_products",
  {
    programId: text("program_id")
      .notNull()
      .references(() => programs.id, { onDelete: "cascade" }),
    stripeProductId: text("stripe_product_id").notNull(),
  },
  (table) => [primaryKey({ columns: [table.programId, table.stripeProductId] })],
);

/** Catalog imported from the owner's Stripe account (Products + Prices: read). */
export const stripeProducts = pgTable("stripe_products", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  active: boolean("active").notNull(),
  importedAt: timestamptz("imported_at").notNull().defaultNow(),
});

export const stripePrices = pgTable(
  "stripe_prices",
  {
    id: text("id").primaryKey(),
    productId: text("product_id")
      .notNull()
      .references(() => stripeProducts.id, { onDelete: "cascade" }),
    currency: text("currency").notNull(),
    unitAmount: integer("unit_amount"),
    recurringInterval: text("recurring_interval"),
    recurringIntervalCount: integer("recurring_interval_count"),
    active: boolean("active").notNull(),
    importedAt: timestamptz("imported_at").notNull().defaultNow(),
  },
  (table) => [index("stripe_prices_product_id_idx").on(table.productId)],
);
