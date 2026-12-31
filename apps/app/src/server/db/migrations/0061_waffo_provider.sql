ALTER TABLE "billing_events" DROP CONSTRAINT "billing_events_provider";--> statement-breakpoint
ALTER TABLE "billing_provider_configs" DROP CONSTRAINT "billing_provider_configs_provider";--> statement-breakpoint
ALTER TABLE "billing_provider_platforms" DROP CONSTRAINT "billing_provider_platforms_provider";--> statement-breakpoint
ALTER TABLE "web_products" DROP CONSTRAINT "web_products_provider";--> statement-breakpoint
ALTER TABLE "billing_events" ADD CONSTRAINT "billing_events_provider" CHECK ("billing_events"."provider" in ('stripe', 'paddle', 'polar', 'creem', 'dodo', 'waffo', 'app_store', 'google_play', 'revenuecat'));--> statement-breakpoint
ALTER TABLE "billing_provider_configs" ADD CONSTRAINT "billing_provider_configs_provider" CHECK ("billing_provider_configs"."provider" in ('stripe', 'paddle', 'polar', 'creem', 'dodo', 'waffo', 'app_store', 'google_play', 'revenuecat'));--> statement-breakpoint
ALTER TABLE "billing_provider_platforms" ADD CONSTRAINT "billing_provider_platforms_provider" CHECK ("billing_provider_platforms"."provider" in ('stripe', 'paddle', 'polar', 'creem', 'dodo', 'waffo', 'app_store', 'google_play', 'revenuecat'));--> statement-breakpoint
ALTER TABLE "web_products" ADD CONSTRAINT "web_products_provider" CHECK ("web_products"."provider" in ('stripe', 'paddle', 'polar', 'creem', 'dodo', 'waffo', 'app_store', 'google_play', 'revenuecat'));