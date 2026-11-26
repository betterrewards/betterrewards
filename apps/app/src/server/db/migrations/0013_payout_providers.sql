ALTER TYPE "public"."payout_status" ADD VALUE IF NOT EXISTS 'submitted' BEFORE 'paid';--> statement-breakpoint
ALTER TABLE "payee_details" ADD COLUMN IF NOT EXISTS "structured_encrypted" text;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN IF NOT EXISTS "provider" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN IF NOT EXISTS "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN IF NOT EXISTS "provider_payout_id" text;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN IF NOT EXISTS "provider_batch_id" text;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN IF NOT EXISTS "provider_status" text;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN IF NOT EXISTS "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN IF NOT EXISTS "submitted_by_user_id" text;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN IF NOT EXISTS "last_synced_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "payouts" ADD CONSTRAINT "payouts_submitted_by_user_id_users_id_fk"
    FOREIGN KEY ("submitted_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payouts_idempotency_key_unique" ON "payouts" USING btree ("idempotency_key") WHERE "payouts"."idempotency_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payouts_provider_payout_id_unique" ON "payouts" USING btree ("provider","provider_payout_id") WHERE "payouts"."provider_payout_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payouts_submitted_idx" ON "payouts" USING btree ("status","last_synced_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payout_provider_configs" (
  "provider" text PRIMARY KEY NOT NULL,
  "enabled" boolean DEFAULT false NOT NULL,
  "mode" text DEFAULT 'sandbox' NOT NULL,
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "secrets_encrypted" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payout_provider_events" (
  "id" text PRIMARY KEY NOT NULL,
  "provider" text NOT NULL,
  "event_type" text NOT NULL,
  "payout_id" text,
  "status" text DEFAULT 'received' NOT NULL,
  "payload" jsonb NOT NULL,
  "error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "processed_at" timestamp with time zone
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "payout_provider_events" ADD CONSTRAINT "payout_provider_events_payout_id_payouts_id_fk"
    FOREIGN KEY ("payout_id") REFERENCES "public"."payouts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payout_provider_events_provider_idx" ON "payout_provider_events" USING btree ("provider","created_at");
