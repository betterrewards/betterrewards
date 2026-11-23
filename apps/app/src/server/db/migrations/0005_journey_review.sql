ALTER TABLE "partners" ADD COLUMN "status_reason" text;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "terms_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "terms_version" text;--> statement-breakpoint
ALTER TABLE "partners" ADD COLUMN "left_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payee_details" ADD COLUMN "tax_encrypted" text;--> statement-breakpoint
ALTER TABLE "programs" ADD COLUMN "promo_notes" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "website_url" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "logo_url" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "about" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "partner_terms" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "payout_day" integer;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "install_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "install_verified_origin" text;--> statement-breakpoint
ALTER TABLE "clicks" ADD COLUMN "channel" text;--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_payout_day" CHECK ("settings"."payout_day" is null or "settings"."payout_day" between 1 and 28);