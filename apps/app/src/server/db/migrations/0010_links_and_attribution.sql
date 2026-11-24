ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "legacy_referral_params" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "short_link_template" text;
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "short_link_verified_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "outbound_domains" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
DO $$ BEGIN
 CREATE TYPE "public"."attribution_model" AS ENUM('last_click', 'first_click');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
ALTER TABLE "programs" ADD COLUMN IF NOT EXISTS "attribution_model" "attribution_model" DEFAULT 'last_click' NOT NULL;
