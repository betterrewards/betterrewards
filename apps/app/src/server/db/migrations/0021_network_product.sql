-- One instance connects to one product; product metadata arrives during OAuth/registration.
ALTER TABLE "network_connection" RENAME COLUMN "company_hash" TO "product_hash";--> statement-breakpoint
UPDATE "network_connection" SET "product_hash" = NULL;--> statement-breakpoint
ALTER TABLE "network_connection" ADD COLUMN "company_id" text;--> statement-breakpoint
ALTER TABLE "network_connection" ADD COLUMN "product_id" text;--> statement-breakpoint
ALTER TABLE "network_connection" ADD COLUMN "product_slug" text;--> statement-breakpoint
ALTER TABLE "network_connection" ADD COLUMN "company_name" text;
