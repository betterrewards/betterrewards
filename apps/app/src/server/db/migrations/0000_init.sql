CREATE TYPE "public"."user_role" AS ENUM('owner', 'admin', 'partner');--> statement-breakpoint
CREATE TYPE "public"."entry_kind" AS ENUM('earning', 'reversal');--> statement-breakpoint
CREATE TYPE "public"."entry_state" AS ENUM('pending', 'approved', 'paid', 'void');--> statement-breakpoint
CREATE TYPE "public"."partner_status" AS ENUM('pending', 'approved', 'rejected', 'suspended');--> statement-breakpoint
CREATE TYPE "public"."payout_batch_status" AS ENUM('open', 'completed');--> statement-breakpoint
CREATE TYPE "public"."payout_status" AS ENUM('pending', 'submitted', 'paid', 'failed');--> statement-breakpoint
CREATE TYPE "public"."webhook_delivery_status" AS ENUM('pending', 'succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."coupon_duration" AS ENUM('once', 'forever', 'repeating');--> statement-breakpoint
CREATE TYPE "public"."commission_duration_kind" AS ENUM('first_payment', 'fixed_months', 'lifetime');--> statement-breakpoint
CREATE TYPE "public"."program_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TYPE "public"."commission_rate_type" AS ENUM('percent', 'flat');--> statement-breakpoint
CREATE TYPE "public"."click_source" AS ENUM('snippet', 'short_link');--> statement-breakpoint
CREATE TYPE "public"."referral_source" AS ENUM('click', 'promotion_code', 'manual');--> statement-breakpoint
CREATE TYPE "public"."stripe_event_status" AS ENUM('received', 'processed', 'ignored', 'failed');--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_rate_limits" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"count" integer NOT NULL,
	"last_request" bigint NOT NULL,
	CONSTRAINT "auth_rate_limits_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"role" "user_role" DEFAULT 'partner' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verifications" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commission_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"partner_id" text NOT NULL,
	"referral_id" text NOT NULL,
	"program_id" text,
	"kind" "entry_kind" NOT NULL,
	"amount" integer NOT NULL,
	"currency" text NOT NULL,
	"state" "entry_state" DEFAULT 'pending' NOT NULL,
	"available_at" timestamp with time zone NOT NULL,
	"payment_key" text,
	"reverses_entry_id" text,
	"commissionable_revenue" integer,
	"stripe_event_id" text,
	"approved_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commission_entries_kind_shape" CHECK (("commission_entries"."kind" = 'earning' and "commission_entries"."amount" > 0 and "commission_entries"."payment_key" is not null and "commission_entries"."reverses_entry_id" is null)
       or ("commission_entries"."kind" = 'reversal' and "commission_entries"."amount" < 0 and "commission_entries"."payment_key" is null and "commission_entries"."reverses_entry_id" is not null)),
	CONSTRAINT "commission_entries_currency" CHECK ("commission_entries"."currency" ~ '^[a-z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "commission_entry_events" (
	"id" text PRIMARY KEY DEFAULT 'cee_' || replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"entry_id" text NOT NULL,
	"from_state" "entry_state",
	"to_state" "entry_state" NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "partner_overrides" (
	"partner_id" text PRIMARY KEY NOT NULL,
	"rate_type" "commission_rate_type",
	"rate_bps" integer,
	"rate_amount" integer,
	"rate_currency" text,
	"duration_kind" "commission_duration_kind",
	"duration_months" integer,
	"hold_days" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "partner_overrides_rate_shape" CHECK (("partner_overrides"."rate_type" is null and "partner_overrides"."rate_bps" is null and "partner_overrides"."rate_amount" is null and "partner_overrides"."rate_currency" is null)
       or ("partner_overrides"."rate_type" = 'percent' and "partner_overrides"."rate_bps" between 0 and 10000 and "partner_overrides"."rate_amount" is null and "partner_overrides"."rate_currency" is null)
       or ("partner_overrides"."rate_type" = 'flat' and "partner_overrides"."rate_bps" is null and "partner_overrides"."rate_amount" > 0 and "partner_overrides"."rate_currency" ~ '^[a-z]{3}$')),
	CONSTRAINT "partner_overrides_duration_shape" CHECK (("partner_overrides"."duration_kind" is not distinct from 'fixed_months') = ("partner_overrides"."duration_months" is not null)
       and ("partner_overrides"."duration_months" is null or "partner_overrides"."duration_months" between 1 and 120)),
	CONSTRAINT "partner_overrides_hold_days" CHECK ("partner_overrides"."hold_days" is null or "partner_overrides"."hold_days" between 0 and 365)
);
--> statement-breakpoint
CREATE TABLE "partners" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"program_id" text NOT NULL,
	"status" "partner_status" DEFAULT 'pending' NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"external_id" text,
	"application_note" text,
	"status_changed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "partners_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "partners_external_id_unique" UNIQUE("external_id")
);
--> statement-breakpoint
CREATE TABLE "promotion_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"partner_id" text NOT NULL,
	"program_id" text NOT NULL,
	"code" text NOT NULL,
	"stripe_promotion_code_id" text NOT NULL,
	"stripe_coupon_id" text NOT NULL,
	"origin" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promotion_codes_stripe_promotion_code_id_unique" UNIQUE("stripe_promotion_code_id")
);
--> statement-breakpoint
CREATE TABLE "referral_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"partner_id" text NOT NULL,
	"code" text NOT NULL,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "referral_codes_code_unique" UNIQUE("code"),
	CONSTRAINT "referral_codes_format" CHECK ("referral_codes"."code" ~ '^[a-z0-9][a-z0-9_-]{1,62}$')
);
--> statement-breakpoint
CREATE TABLE "payout_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"status" "payout_batch_status" DEFAULT 'open' NOT NULL,
	"adapter" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "payout_items" (
	"payout_id" text NOT NULL,
	"entry_id" text NOT NULL,
	CONSTRAINT "payout_items_payout_id_entry_id_pk" PRIMARY KEY("payout_id","entry_id")
);
--> statement-breakpoint
CREATE TABLE "payouts" (
	"id" text PRIMARY KEY NOT NULL,
	"batch_id" text NOT NULL,
	"partner_id" text NOT NULL,
	"currency" text NOT NULL,
	"amount" integer NOT NULL,
	"status" "payout_status" DEFAULT 'pending' NOT NULL,
	"reference" text,
	"error" text,
	"paid_at" timestamp with time zone,
	"paid_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payouts_amount_positive" CHECK ("payouts"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"endpoint_id" text NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "webhook_delivery_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_status_code" integer,
	"last_error" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_endpoints" (
	"id" text PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"description" text,
	"event_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "program_eligible_products" (
	"program_id" text NOT NULL,
	"stripe_product_id" text NOT NULL,
	CONSTRAINT "program_eligible_products_program_id_stripe_product_id_pk" PRIMARY KEY("program_id","stripe_product_id")
);
--> statement-breakpoint
CREATE TABLE "programs" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"status" "program_status" DEFAULT 'active' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"destination_url" text NOT NULL,
	"rate_type" "commission_rate_type" NOT NULL,
	"rate_bps" integer,
	"rate_amount" integer,
	"rate_currency" text,
	"duration_kind" "commission_duration_kind" NOT NULL,
	"duration_months" integer,
	"hold_days" integer NOT NULL,
	"attribution_window_days" integer NOT NULL,
	"discount_bps" integer,
	"coupon_duration" "coupon_duration",
	"coupon_duration_months" integer,
	"stripe_coupon_id" text,
	"ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "programs_slug_unique" UNIQUE("slug"),
	CONSTRAINT "programs_rate_shape" CHECK (("programs"."rate_type" = 'percent' and "programs"."rate_bps" between 0 and 10000 and "programs"."rate_amount" is null and "programs"."rate_currency" is null)
       or ("programs"."rate_type" = 'flat' and "programs"."rate_bps" is null and "programs"."rate_amount" > 0 and "programs"."rate_currency" ~ '^[a-z]{3}$')),
	CONSTRAINT "programs_duration_shape" CHECK (("programs"."duration_kind" = 'fixed_months') = ("programs"."duration_months" is not null)
       and ("programs"."duration_months" is null or "programs"."duration_months" between 1 and 120)),
	CONSTRAINT "programs_hold_days" CHECK ("programs"."hold_days" between 0 and 365),
	CONSTRAINT "programs_window_days" CHECK ("programs"."attribution_window_days" between 1 and 365),
	CONSTRAINT "programs_discount_shape" CHECK (("programs"."discount_bps" is null or "programs"."discount_bps" between 1 and 10000)
       and (("programs"."coupon_duration" = 'repeating') = ("programs"."coupon_duration_months" is not null)))
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"business_name" text DEFAULT '' NOT NULL,
	"auto_approve_partners" boolean DEFAULT false NOT NULL,
	"payout_minimums" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"stripe_permissions" jsonb,
	"stripe_permissions_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_singleton" CHECK ("settings"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "stripe_prices" (
	"id" text PRIMARY KEY NOT NULL,
	"product_id" text NOT NULL,
	"currency" text NOT NULL,
	"unit_amount" integer,
	"recurring_interval" text,
	"recurring_interval_count" integer,
	"active" boolean NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stripe_products" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"active" boolean NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"actor_user_id" text,
	"subject_type" text,
	"subject_id" text,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "request_rate_limits" (
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "request_rate_limits_key_window_start_pk" PRIMARY KEY("key","window_start")
);
--> statement-breakpoint
CREATE TABLE "clicks" (
	"id" text PRIMARY KEY NOT NULL,
	"partner_id" text NOT NULL,
	"code" text NOT NULL,
	"source" "click_source" NOT NULL,
	"landing_url" text,
	"referrer" text,
	"referrer_host" text,
	"country" text,
	"is_bot" boolean DEFAULT false NOT NULL,
	"ip_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "referrals" (
	"id" text PRIMARY KEY NOT NULL,
	"partner_id" text NOT NULL,
	"stripe_customer_id" text NOT NULL,
	"source" "referral_source" NOT NULL,
	"click_id" text,
	"promotion_code_id" text,
	"subscription_status" text,
	"subscription_ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "referrals_stripe_customer_id_unique" UNIQUE("stripe_customer_id")
);
--> statement-breakpoint
CREATE TABLE "stripe_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"livemode" boolean NOT NULL,
	"object_id" text,
	"status" "stripe_event_status" DEFAULT 'received' NOT NULL,
	"payload" jsonb,
	"outcome" jsonb,
	"error" text,
	"stripe_created_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_referral_id_referrals_id_fk" FOREIGN KEY ("referral_id") REFERENCES "public"."referrals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_entries" ADD CONSTRAINT "commission_entries_reverses_entry_fk" FOREIGN KEY ("reverses_entry_id") REFERENCES "public"."commission_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_entry_events" ADD CONSTRAINT "commission_entry_events_entry_id_commission_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."commission_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_overrides" ADD CONSTRAINT "partner_overrides_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_codes" ADD CONSTRAINT "promotion_codes_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_codes" ADD CONSTRAINT "promotion_codes_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_codes" ADD CONSTRAINT "referral_codes_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_items" ADD CONSTRAINT "payout_items_payout_id_payouts_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payouts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_items" ADD CONSTRAINT "payout_items_entry_id_commission_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."commission_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_batch_id_payout_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."payout_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_paid_by_user_id_users_id_fk" FOREIGN KEY ("paid_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_endpoint_id_webhook_endpoints_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "public"."webhook_endpoints"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "program_eligible_products" ADD CONSTRAINT "program_eligible_products_program_id_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_prices" ADD CONSTRAINT "stripe_prices_product_id_stripe_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."stripe_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clicks" ADD CONSTRAINT "clicks_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_click_id_clicks_id_fk" FOREIGN KEY ("click_id") REFERENCES "public"."clicks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_promotion_code_id_promotion_codes_id_fk" FOREIGN KEY ("promotion_code_id") REFERENCES "public"."promotion_codes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_user_id_idx" ON "accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "auth_rate_limits_last_request_idx" ON "auth_rate_limits" USING btree ("last_request");--> statement-breakpoint
CREATE INDEX "sessions_user_id_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verifications_identifier_idx" ON "verifications" USING btree ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "commission_entries_earning_payment_key_unique" ON "commission_entries" USING btree ("payment_key") WHERE "commission_entries"."kind" = 'earning';--> statement-breakpoint
CREATE INDEX "commission_entries_partner_state_idx" ON "commission_entries" USING btree ("partner_id","state");--> statement-breakpoint
CREATE INDEX "commission_entries_referral_idx" ON "commission_entries" USING btree ("referral_id","created_at");--> statement-breakpoint
CREATE INDEX "commission_entries_reverses_idx" ON "commission_entries" USING btree ("reverses_entry_id");--> statement-breakpoint
CREATE INDEX "commission_entries_pending_available_idx" ON "commission_entries" USING btree ("available_at") WHERE "commission_entries"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "commission_entry_events_entry_idx" ON "commission_entry_events" USING btree ("entry_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "partners_email_lower_unique" ON "partners" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "partners_program_status_idx" ON "partners" USING btree ("program_id","status");--> statement-breakpoint
CREATE INDEX "promotion_codes_partner_id_idx" ON "promotion_codes" USING btree ("partner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_codes_code_lower_unique" ON "promotion_codes" USING btree (lower("code"));--> statement-breakpoint
CREATE INDEX "referral_codes_partner_id_idx" ON "referral_codes" USING btree ("partner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payout_items_entry_unique" ON "payout_items" USING btree ("entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payouts_batch_partner_currency_unique" ON "payouts" USING btree ("batch_id","partner_id","currency");--> statement-breakpoint
CREATE INDEX "payouts_partner_idx" ON "payouts" USING btree ("partner_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_deliveries_endpoint_event_unique" ON "webhook_deliveries" USING btree ("endpoint_id","event_id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_due_idx" ON "webhook_deliveries" USING btree ("next_attempt_at") WHERE "webhook_deliveries"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "programs_single_default" ON "programs" USING btree ("is_default") WHERE "programs"."is_default";--> statement-breakpoint
CREATE INDEX "stripe_prices_product_id_idx" ON "stripe_prices" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "audit_events_created_idx" ON "audit_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "audit_events_subject_idx" ON "audit_events" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "request_rate_limits_window_idx" ON "request_rate_limits" USING btree ("window_start");--> statement-breakpoint
CREATE INDEX "clicks_partner_created_idx" ON "clicks" USING btree ("partner_id","created_at");--> statement-breakpoint
CREATE INDEX "clicks_created_idx" ON "clicks" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "referrals_partner_created_idx" ON "referrals" USING btree ("partner_id","created_at");--> statement-breakpoint
CREATE INDEX "stripe_events_status_idx" ON "stripe_events" USING btree ("status","received_at") WHERE "stripe_events"."status" in ('received', 'failed');--> statement-breakpoint
CREATE INDEX "stripe_events_object_id_idx" ON "stripe_events" USING btree ("object_id");