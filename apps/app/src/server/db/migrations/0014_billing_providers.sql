CREATE TABLE IF NOT EXISTS "billing_provider_configs" (
  "provider" text PRIMARY KEY NOT NULL,
  "enabled" boolean DEFAULT false NOT NULL,
  "mode" text DEFAULT 'sandbox' NOT NULL,
  "config" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "secrets_encrypted" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "billing_provider_events" (
  "id" text PRIMARY KEY NOT NULL,
  "provider" text NOT NULL,
  "event_type" text NOT NULL,
  "environment" text DEFAULT 'Production' NOT NULL,
  "transaction_id" text,
  "original_transaction_id" text,
  "status" text DEFAULT 'received' NOT NULL,
  "outcome" jsonb,
  "error" text,
  "received_at" timestamp with time zone DEFAULT now() NOT NULL,
  "processed_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "billing_provider_events_provider_idx" ON "billing_provider_events" USING btree ("provider","received_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mobile_attribution_tokens" (
  "platform" text NOT NULL,
  "external_account_id" text NOT NULL,
  "click_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "mobile_attribution_tokens_platform_external_account_id_pk" PRIMARY KEY("platform","external_account_id")
);--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "mobile_attribution_tokens" ADD CONSTRAINT "mobile_attribution_tokens_click_id_clicks_id_fk"
    FOREIGN KEY ("click_id") REFERENCES "public"."clicks"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mobile_attribution_tokens_click_idx" ON "mobile_attribution_tokens" USING btree ("click_id");
