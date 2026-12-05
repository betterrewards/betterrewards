-- The owner's mobile app, for Universal Links / App Links on TRACKING_DOMAIN and for sending
-- phone visitors of short links to the app. Nothing here is secret.
ALTER TABLE "settings" ADD COLUMN "ios_team_id" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "ios_bundle_id" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "app_store_id" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "android_package_name" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "android_cert_fingerprints" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "app_url_scheme" text;--> statement-breakpoint
-- The app's App Store listing as last read, for the app link page.
ALTER TABLE "settings" ADD COLUMN "app_store_listing" jsonb;--> statement-breakpoint
-- Per program: short links send phone visitors to the app once it is set up.
ALTER TABLE "programs" ADD COLUMN "app_links" boolean DEFAULT true NOT NULL;
