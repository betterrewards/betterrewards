-- Store catalog (App Store subscriptions, Google Play base plans), the store products each program
-- pays on and discounts, and the offers the instance manages in the stores for them.
CREATE TYPE "public"."store_offer_status" AS ENUM('pending', 'active', 'failed', 'unsupported', 'removed');--> statement-breakpoint
CREATE TYPE "public"."store_provider" AS ENUM('apple_iap', 'google_play');--> statement-breakpoint
CREATE TABLE "program_store_offers" (
	"id" text PRIMARY KEY NOT NULL,
	"program_id" text NOT NULL,
	"store_product_id" text NOT NULL,
	"provider" "store_provider" NOT NULL,
	"status" "store_offer_status" DEFAULT 'pending' NOT NULL,
	"target_product_id" text,
	"target_base_plan_id" text,
	"external_offer_id" text,
	"external_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"discount_bps" integer,
	"discount_periods" integer,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"message" text,
	"synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "program_store_offers_discount" CHECK ("program_store_offers"."discount_bps" is null or "program_store_offers"."discount_bps" between 1 and 10000)
);--> statement-breakpoint
CREATE TABLE "program_store_products" (
	"program_id" text NOT NULL,
	"store_product_id" text NOT NULL,
	"referral_product_id" text,
	CONSTRAINT "program_store_products_program_id_store_product_id_pk" PRIMARY KEY("program_id","store_product_id")
);--> statement-breakpoint
CREATE TABLE "store_products" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" "store_provider" NOT NULL,
	"product_id" text NOT NULL,
	"base_plan_id" text DEFAULT '' NOT NULL,
	"name" text NOT NULL,
	"group_name" text,
	"billing_period" text,
	"reference_price_minor" integer,
	"reference_currency" text,
	"external_ref" text,
	"active" boolean DEFAULT true NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "program_store_offers" ADD CONSTRAINT "program_store_offers_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "program_store_offers" ADD CONSTRAINT "program_store_offers_store_product_id_store_products_id_fk" FOREIGN KEY ("store_product_id") REFERENCES "public"."store_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "program_store_products" ADD CONSTRAINT "program_store_products_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "program_store_products" ADD CONSTRAINT "program_store_products_store_product_id_store_products_id_fk" FOREIGN KEY ("store_product_id") REFERENCES "public"."store_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "program_store_products" ADD CONSTRAINT "program_store_products_referral_product_id_store_products_id_fk" FOREIGN KEY ("referral_product_id") REFERENCES "public"."store_products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "program_store_offers_product" ON "program_store_offers" USING btree ("program_id","store_product_id");--> statement-breakpoint
CREATE INDEX "program_store_products_referral_idx" ON "program_store_products" USING btree ("referral_product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "store_products_identity" ON "store_products" USING btree ("provider","product_id","base_plan_id");
