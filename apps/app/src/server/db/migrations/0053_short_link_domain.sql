ALTER TABLE "settings" ADD COLUMN "contact_email" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "tracking_domain" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "tracking_domain_verified_at" timestamp with time zone;