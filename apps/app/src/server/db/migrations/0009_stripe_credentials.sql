ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "stripe_api_key_encrypted" text;
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "stripe_api_key_last4" text;
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "stripe_webhook_secret_encrypted" text;
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "stripe_webhook_endpoint_id" text;
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "stripe_credentials_updated_at" timestamp with time zone;
