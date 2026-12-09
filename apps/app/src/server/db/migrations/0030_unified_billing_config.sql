-- Record refund reversibility directly on billing_provider_events instead of branching on provider names.
ALTER TABLE "billing_provider_events"
  ADD COLUMN IF NOT EXISTS "refund_reversible" boolean DEFAULT false NOT NULL;--> statement-breakpoint

-- Stripe credentials and permissions now live in the unified `billing_provider_configs` table.
ALTER TABLE "settings"
  DROP COLUMN IF EXISTS "stripe_permissions",
  DROP COLUMN IF EXISTS "stripe_permissions_checked_at",
  DROP COLUMN IF EXISTS "stripe_api_key_encrypted",
  DROP COLUMN IF EXISTS "stripe_api_key_last4",
  DROP COLUMN IF EXISTS "stripe_webhook_secret_encrypted",
  DROP COLUMN IF EXISTS "stripe_webhook_endpoint_id",
  DROP COLUMN IF EXISTS "stripe_credentials_updated_at";
