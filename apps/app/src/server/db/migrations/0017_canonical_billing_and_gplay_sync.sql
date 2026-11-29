ALTER TABLE "referrals" ADD COLUMN IF NOT EXISTS "subscription_expires_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "referrals" ADD COLUMN IF NOT EXISTS "next_sync_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "referrals" ADD COLUMN IF NOT EXISTS "root_referral_id" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "referrals_next_sync_idx" ON "referrals" USING btree ("next_sync_at") WHERE "next_sync_at" is not null;
