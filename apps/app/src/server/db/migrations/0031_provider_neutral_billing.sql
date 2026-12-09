-- Billing tables named after Stripe hold what any connector provides. Renamed to say so:
-- promotion codes keep the provider's ids, programs pay on the web catalog (Stripe today), and
-- every provider's inbound events share one log. Stripe's events move into it with their
-- payload (cleared once processed), the object they are about and when Stripe created them.
ALTER TABLE "promotion_codes" RENAME COLUMN "stripe_promotion_code_id" TO "external_id";--> statement-breakpoint
ALTER TABLE "promotion_codes" RENAME COLUMN "stripe_coupon_id" TO "coupon_id";--> statement-breakpoint
ALTER TABLE "promotion_codes" RENAME CONSTRAINT "promotion_codes_stripe_promotion_code_id_unique" TO "promotion_codes_external_id_unique";--> statement-breakpoint
ALTER TABLE "programs" RENAME COLUMN "stripe_coupon_id" TO "coupon_id";--> statement-breakpoint
ALTER TABLE "program_eligible_products" RENAME TO "program_web_products";--> statement-breakpoint
ALTER TABLE "program_web_products" RENAME COLUMN "stripe_product_id" TO "product_id";--> statement-breakpoint
ALTER TABLE "program_web_products" RENAME CONSTRAINT "program_eligible_products_program_id_stripe_product_id_pk" TO "program_web_products_program_id_product_id_pk";--> statement-breakpoint
ALTER TABLE "program_web_products" RENAME CONSTRAINT "program_eligible_products_program_id_programs_id_fk" TO "program_web_products_program_id_programs_id_fk";--> statement-breakpoint
ALTER TABLE "stripe_products" RENAME TO "web_products";--> statement-breakpoint
ALTER TABLE "stripe_prices" RENAME TO "web_prices";--> statement-breakpoint
ALTER TABLE "web_prices" RENAME CONSTRAINT "stripe_prices_product_id_stripe_products_id_fk" TO "web_prices_product_id_web_products_id_fk";--> statement-breakpoint
ALTER INDEX "stripe_prices_product_id_idx" RENAME TO "web_prices_product_id_idx";--> statement-breakpoint
ALTER TABLE "billing_provider_events" RENAME TO "billing_events";--> statement-breakpoint
ALTER INDEX "billing_provider_events_provider_idx" RENAME TO "billing_events_provider_idx";--> statement-breakpoint
ALTER INDEX "billing_provider_events_refunded_payment_idx" RENAME TO "billing_events_refunded_payment_idx";--> statement-breakpoint
ALTER TABLE "billing_events" ADD COLUMN "payload" jsonb;--> statement-breakpoint
ALTER TABLE "billing_events" ADD COLUMN "object_id" text;--> statement-breakpoint
ALTER TABLE "billing_events" ADD COLUMN "provider_created_at" timestamp with time zone;--> statement-breakpoint
INSERT INTO "billing_events" ("id", "provider", "event_type", "environment", "status", "payload", "outcome", "error", "object_id", "provider_created_at", "received_at", "processed_at")
  SELECT "id", 'stripe', "type", CASE WHEN "livemode" THEN 'Production' ELSE 'Sandbox' END, "status"::text, "payload", "outcome", "error", "object_id", "stripe_created_at", "received_at", "processed_at"
  FROM "stripe_events"
  ON CONFLICT ("id") DO NOTHING;--> statement-breakpoint
DROP TABLE "stripe_events";--> statement-breakpoint
DROP TYPE "stripe_event_status";--> statement-breakpoint
CREATE INDEX "billing_events_pending_idx" ON "billing_events" USING btree ("status","received_at") WHERE "billing_events"."status" in ('received', 'failed');--> statement-breakpoint
CREATE INDEX "billing_events_object_id_idx" ON "billing_events" USING btree ("object_id") WHERE "billing_events"."object_id" is not null;
