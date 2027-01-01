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
  unique,
  foreignKey,
} from "drizzle-orm/pg-core";
import type { AppStoreListing } from "../../../lib/store-listings";
import { bytea, createdAt, minorUnits, timestamptz, updatedAt } from "./columns";
import { BILLING_PROVIDER_IDS, oneOf } from "./providers";
import { tenantId, tenantPolicy, tenantReference, tenantScoped } from "./tenants";

/** Instance-wide settings: exactly one row (id = 1). */
/** The test device's binding for the mobile install check (`settings.install_check_binding`). */
export type InstallCheckBinding = {
  platform: "ios" | "android" | "web";
  externalAccountId: string;
  clickId: string;
  /** ISO time of the binding. */
  boundAt: string;
};

export const settings = pgTable(
  "settings",
  {
    tenantId: tenantId(),
    id: integer("id").notNull().default(1),
    businessName: text("business_name").notNull().default(""),
    /** Shown to partners on the join page and in the portal. */
    websiteUrl: text("website_url"),
    /** Where partners reach the business: the reply-to of the emails they get. */
    contactEmail: text("contact_email"),
    logoUrl: text("logo_url"),
    /** One line under the name, and the description below it: limited Markdown (lib/rich-text). */
    tagline: text("tagline"),
    about: text("about"),
    /** Who the product is for, as short labels. */
    audiences: text("audiences")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Partner agreement. When set, applicants must accept it. */
    partnerTerms: text("partner_terms"),
    /** Day of the month (1 to 28) a payout batch is prepared; null = whenever the owner runs one. */
    payoutDay: integer("payout_day"),
    /** The tracking snippet last reported from this origin during the install check. */
    installVerifiedAt: timestamptz("install_verified_at"),
    installVerifiedOrigin: text("install_verified_origin"),
    /** A Stripe payment arrived carrying the install-check click id: the click reaches Stripe. */
    attributionVerifiedAt: timestamptz("attribution_verified_at"),
    /**
     * The mobile install check in an app that passes its own user id to the store: the user id
     * the owner's test device bound to the test code. Its click id is not a real click, so it
     * cannot live in mobile_attribution_tokens; a store purchase for this account proves the path.
     */
    installCheckBinding: jsonb("install_check_binding").$type<InstallCheckBinding>(),
    /** New partner sign-ups are approved without owner review. */
    autoApprovePartners: boolean("auto_approve_partners").notNull().default(false),
    /**
     * Manual review also asks applicants for proof (a screenshot, media kit or stats link).
     * Off: a name and one channel are enough, and proof stays optional.
     */
    requirePartnerProof: boolean("require_partner_proof").notNull().default(false),
    /** New partners whose link brings no visitors are emailed how to start (services/start-emails.ts). */
    startEmails: boolean("start_emails").notNull().default(true),
    /**
     * The owner's display currency (lowercase ISO 4217): reports and totals are converted into
     * it at reference rates; commissions and payouts keep their own currency. Null until chosen.
     */
    displayCurrency: text("display_currency"),
    /** Minimum payout per lowercase currency, minor units: { "usd": 5000 }. */
    payoutMinimums: jsonb("payout_minimums")
      .$type<Record<string, number>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /**
     * Cloudflare without APP_URL: the address the app was last opened at, so cron ticks (which
     * have no request) can still build links in emails.
     */
    appUrlSeen: text("app_url_seen"),
    /**
     * Query parameters accepted besides `via`, for links shared before betterrewards.
     * Append-only: removing one would break links already out there.
     */
    legacyReferralParams: text("legacy_referral_params")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * The owner's short-link domain, e.g. go.acme.com: `https://go.acme.com/<code>`, served by this
     * instance. TRACKING_DOMAIN, where set, comes first. Partners get links on it once verified.
     */
    trackingDomain: text("tracking_domain"),
    trackingDomainVerifiedAt: timestamptz("tracking_domain_verified_at"),
    /** Custom short link served by a redirect on the owner's site, e.g. https://acme.com/r/{code}. */
    shortLinkTemplate: text("short_link_template"),
    shortLinkVerifiedAt: timestamptz("short_link_verified_at"),
    /**
     * Other domains of the owner (e.g. the app on another domain). The snippet adds the click
     * id to links to them, so attribution survives the switch.
     */
    outboundDomains: text("outbound_domains")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * The owner's mobile app, for links on the short-link domain: the Universal Links / App Links
     * files served there and where phone visitors are sent. None of it is secret.
     */
    iosTeamId: text("ios_team_id"),
    iosBundleId: text("ios_bundle_id"),
    /** The numeric App Store id (apps.apple.com/app/id<appStoreId>). */
    appStoreId: text("app_store_id"),
    androidPackageName: text("android_package_name"),
    /** SHA-256 fingerprints of the app's signing certificates, AA:BB:… uppercase. */
    androidCertFingerprints: text("android_cert_fingerprints")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** The app's custom URL scheme (e.g. "acme"), for "Open the app" on the iOS link page. */
    appUrlScheme: text("app_url_scheme"),
    /** The app's App Store listing as last read, shown on the app link page. */
    appStoreListing: jsonb("app_store_listing").$type<AppStoreListing>(),
    onboardingCompletedAt: timestamptz("onboarding_completed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    tenantPolicy(table),
    primaryKey({ columns: [table.tenantId, table.id] }),
    check("settings_singleton", sql`${table.id} = 1`),
    check(
      "settings_payout_day",
      sql`${table.payoutDay} is null or ${table.payoutDay} between 1 and 28`,
    ),
  ],
);

/**
 * Uploaded brand logo binary stored separately from `settings` so routine settings reads
 * never haul image bytes over the wire. Singleton row (id = 1).
 */
export const brandLogos = pgTable(
  "brand_logos",
  {
    tenantId: tenantId(),
    id: integer("id").notNull().default(1),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    hash: text("hash").notNull(),
    data: bytea("data").notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [
    tenantPolicy(table),
    primaryKey({ columns: [table.tenantId, table.id] }),
    check("brand_logos_singleton", sql`${table.id} = 1`),
    check("brand_logos_size_positive", sql`${table.sizeBytes} > 0`),
  ],
);

/**
 * Pictures of the product for its public page, in the owner's order; the first is the cover. The
 * bytes live in `product_image_files`, as the logo's do apart from `settings`.
 */
export const productImages = pgTable(
  "product_images",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    position: integer("position").notNull(),
    caption: text("caption"),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    hash: text("hash").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    tenantPolicy(table),
    unique("product_images_tenant_id_unique").on(table.tenantId, table.id),
    check(
      "product_images_positive",
      sql`${table.sizeBytes} > 0 and ${table.width} > 0 and ${table.height} > 0`,
    ),
  ],
);

export const productImageFiles = pgTable(
  "product_image_files",
  {
    tenantId: tenantId(),
    imageId: text("image_id").primaryKey(),
    data: bytea("data").notNull(),
  },
  (table) => [
    ...tenantScoped("product_image_files", table),
    tenantReference("product_image_files_image_fk", table, table.imageId, productImages).onDelete(
      "cascade",
    ),
  ],
);

export const programStatus = pgEnum("program_status", ["active", "archived"]);
export const rateType = pgEnum("commission_rate_type", ["percent", "flat"]);
export const durationKind = pgEnum("commission_duration_kind", [
  "first_payment",
  "fixed_months",
  "lifetime",
]);
/** Mirrors Stripe Coupon `duration`; "repeating" requires coupon_duration_months. */
export const couponDuration = pgEnum("coupon_duration", ["once", "repeating"]);
/** Which click the browser keeps when a visitor clicks several partner links. */
export const attributionModel = pgEnum("attribution_model", ["last_click", "first_click"]);

export const programs = pgTable(
  "programs",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    status: programStatus("status").notNull().default("active"),
    isDefault: boolean("is_default").notNull().default(false),
    /** Where short links and the join page send visitors (the SaaS landing page). */
    destinationUrl: text("destination_url").notNull(),
    rateType: rateType("rate_type").notNull(),
    rateBps: integer("rate_bps"),
    rateAmount: minorUnits("rate_amount"),
    rateCurrency: text("rate_currency"),
    durationKind: durationKind("duration_kind").notNull(),
    durationMonths: integer("duration_months"),
    holdDays: integer("hold_days").notNull(),
    attributionWindowDays: integer("attribution_window_days").notNull(),
    attributionModel: attributionModel("attribution_model").notNull().default("last_click"),
    /** Customer discount through partner promotion codes (basis points). Null = no discount. */
    discountBps: integer("discount_bps"),
    couponDuration: couponDuration("coupon_duration"),
    couponDurationMonths: integer("coupon_duration_months"),
    /** The coupon made in the web payment provider when the program has a discount. */
    couponId: text("coupon_id"),
    /** Optional Apple StoreKit 2 Promotional Offer / Offer Code identifier shared by this program. */
    appStoreOfferId: text("app_store_offer_id"),
    /** Optional Google Play Developer-Determined Offer identifier shared by this program. */
    googlePlayOfferId: text("google_play_offer_id"),
    /**
     * Short links send phone visitors to the owner's app (Play Store, or the iOS link page)
     * when the app is set up; off = they land on destinationUrl like everyone else.
     */
    appLinks: boolean("app_links").notNull().default(true),
    endsAt: timestamptz("ends_at"),
    /** Shown on the join page and wherever the program is listed. */
    description: text("description"),
    /**
     * Discoverable by people without the join link: the `/` directory, the sitemap, the portal's
     * other programs, onboarding, and partner directories reading the Admin API. Off: invite-only.
     */
    listed: boolean("listed").notNull().default(true),
    /** Links and copy partners can use when promoting; shown on their links page. */
    promoNotes: text("promo_notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    tenantPolicy(table),
    unique("programs_tenant_id_unique").on(table.tenantId, table.id),
    unique("programs_slug_unique").on(table.slug, table.tenantId),
    uniqueIndex("programs_single_default")
      .on(table.tenantId)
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

export const programMaterialKind = pgEnum("program_material_kind", ["image", "text", "link"]);

/**
 * Something a partner can post as-is: copy with their own link/code filled in, a page
 * on the owner's site stamped with their `?via=`, or a downloadable image. The check
 * below is the shape each kind must have: text carries only `body`, a link only `url`,
 * an image only its type/size/hash (the bytes live in `program_material_files`, so a
 * list read never hauls them over the wire — the `brand_logos` split).
 */
export const programMaterials = pgTable(
  "program_materials",
  {
    tenantId: tenantId(),
    id: text("id").primaryKey(),
    programId: text("program_id").notNull(),
    kind: programMaterialKind("kind").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    url: text("url"),
    mimeType: text("mime_type"),
    sizeBytes: integer("size_bytes"),
    hash: text("hash"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    tenantPolicy(table),
    unique("program_materials_tenant_id_unique").on(table.tenantId, table.id),
    tenantReference("program_materials_program_fk", table, table.programId, programs).onDelete(
      "cascade",
    ),
    index("program_materials_program_created_idx").on(table.programId, table.createdAt),
    check(
      "program_materials_kind_shape",
      sql`(${table.kind} = 'text' and ${table.body} is not null and ${table.url} is null and ${table.mimeType} is null and ${table.sizeBytes} is null and ${table.hash} is null)
       or (${table.kind} = 'link' and ${table.body} is null and ${table.url} is not null and ${table.mimeType} is null and ${table.sizeBytes} is null and ${table.hash} is null)
       or (${table.kind} = 'image' and ${table.body} is null and ${table.url} is null and ${table.mimeType} is not null and ${table.sizeBytes} > 0 and ${table.hash} is not null)`,
    ),
  ],
);

/** An image material's bytes, keyed by the material (cascade-deleted with it). */
export const programMaterialFiles = pgTable(
  "program_material_files",
  {
    tenantId: tenantId(),
    materialId: text("material_id").primaryKey(),
    data: bytea("data").notNull(),
  },
  (table) => [
    ...tenantScoped("program_material_files", table),
    tenantReference(
      "program_material_files_material_fk",
      table,
      table.materialId,
      programMaterials,
    ).onDelete("cascade"),
  ],
);

/** Web products a program pays on. No rows = every product. */
export const programWebProducts = pgTable(
  "program_web_products",
  {
    tenantId: tenantId(),
    programId: text("program_id").notNull(),
    productId: text("product_id").notNull(),
  },
  (table) => [
    ...tenantScoped("program_web_products", table),
    tenantReference("program_web_products_program_fk", table, table.programId, programs).onDelete(
      "cascade",
    ),
    foreignKey({
      columns: [table.productId, table.tenantId],
      foreignColumns: [webProducts.id, webProducts.tenantId],
      name: "program_web_products_product_fk",
    }).onDelete("cascade"),
    primaryKey({ columns: [table.programId, table.productId] }),
  ],
);

/**
 * The web payment providers' catalogs, imported through each provider's connector so programs
 * can pick what they pay on. App Store and Google Play products are in `store_products`.
 */
export const webProducts = pgTable(
  "web_products",
  {
    tenantId: tenantId(),
    /** The provider's product id. */
    id: text("id").notNull(),
    /** The web billing provider the product was imported from. */
    provider: text("provider", { enum: BILLING_PROVIDER_IDS }).notNull().default("stripe"),
    name: text("name").notNull(),
    active: boolean("active").notNull(),
    importedAt: timestamptz("imported_at").notNull().defaultNow(),
  },
  (table) => [
    ...tenantScoped("web_products", table),
    primaryKey({ columns: [table.id, table.tenantId] }),
    oneOf("web_products_provider", table.provider, BILLING_PROVIDER_IDS),
  ],
);

export const webPrices = pgTable(
  "web_prices",
  {
    tenantId: tenantId(),
    /** The provider's price id. */
    id: text("id").notNull(),
    productId: text("product_id").notNull(),
    currency: text("currency").notNull(),
    unitAmount: minorUnits("unit_amount"),
    recurringInterval: text("recurring_interval"),
    recurringIntervalCount: integer("recurring_interval_count"),
    active: boolean("active").notNull(),
    importedAt: timestamptz("imported_at").notNull().defaultNow(),
  },
  (table) => [
    ...tenantScoped("web_prices", table),
    primaryKey({ columns: [table.id, table.tenantId] }),
    foreignKey({
      columns: [table.productId, table.tenantId],
      foreignColumns: [webProducts.id, webProducts.tenantId],
      name: "web_prices_product_fk",
    }).onDelete("cascade"),
    index("web_prices_product_id_idx").on(table.productId),
  ],
);
