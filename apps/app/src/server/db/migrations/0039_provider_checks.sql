-- Provider ids are text with a CHECK everywhere: the billing and payout columns had no check at
-- all, and the store columns were a Postgres enum, which a new provider would have to alter.
ALTER TABLE "store_products" ALTER COLUMN "provider" SET DATA TYPE text USING "provider"::text;--> statement-breakpoint
ALTER TABLE "program_store_offers" ALTER COLUMN "provider" SET DATA TYPE text USING "provider"::text;--> statement-breakpoint
DROP TYPE "public"."store_provider";--> statement-breakpoint
ALTER TABLE "store_products" ADD CONSTRAINT "store_products_provider" CHECK ("store_products"."provider" in ('app_store', 'google_play'));--> statement-breakpoint
ALTER TABLE "program_store_offers" ADD CONSTRAINT "program_store_offers_provider" CHECK ("program_store_offers"."provider" in ('app_store', 'google_play'));--> statement-breakpoint
ALTER TABLE "billing_provider_configs" ADD CONSTRAINT "billing_provider_configs_provider" CHECK ("billing_provider_configs"."provider" in ('stripe', 'app_store', 'google_play', 'revenuecat'));--> statement-breakpoint
ALTER TABLE "billing_provider_platforms" ADD CONSTRAINT "billing_provider_platforms_provider" CHECK ("billing_provider_platforms"."provider" in ('stripe', 'app_store', 'google_play', 'revenuecat'));--> statement-breakpoint
ALTER TABLE "billing_events" ADD CONSTRAINT "billing_events_provider" CHECK ("billing_events"."provider" in ('stripe', 'app_store', 'google_play', 'revenuecat'));--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_provider" CHECK ("payouts"."provider" in ('manual', 'paypal', 'wise'));--> statement-breakpoint
ALTER TABLE "payout_provider_configs" ADD CONSTRAINT "payout_provider_configs_provider" CHECK ("payout_provider_configs"."provider" in ('paypal', 'wise'));--> statement-breakpoint
ALTER TABLE "payout_provider_events" ADD CONSTRAINT "payout_provider_events_provider" CHECK ("payout_provider_events"."provider" in ('paypal', 'wise'));
