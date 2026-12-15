-- The Apple billing provider is named after the system it reads, the App Store: `app_store`
-- (was `apple_iap`), next to `google_play`. Stored provider ids and the program's offer column follow.
ALTER TYPE "public"."store_provider" RENAME VALUE 'apple_iap' TO 'app_store';--> statement-breakpoint
UPDATE "billing_provider_configs" SET "provider" = 'app_store' WHERE "provider" = 'apple_iap';--> statement-breakpoint
UPDATE "billing_provider_platforms" SET "provider" = 'app_store' WHERE "provider" = 'apple_iap';--> statement-breakpoint
UPDATE "billing_events" SET "provider" = 'app_store' WHERE "provider" = 'apple_iap';--> statement-breakpoint
ALTER TABLE "programs" RENAME COLUMN "apple_offer_id" TO "app_store_offer_id";
